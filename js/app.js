import { GENRES, ROOM_DECK_SEED } from './config.js';
import {
  ensureAuth,
  normalizeNameKey,
  saveUserProfile,
  recordVote,
  removeVote,
  clearMyVotes,
  setMovieWatched,
  createCustomMovie,
  deleteCustomMovie,
  subscribeRoomData,
} from './sync.js';
import { SwipeDeckController } from './swipe.js';

const STORAGE_NAME_KEY = 'cinematch_user_name_v1';

// Deterministic seeded shuffle so both phones browse the exact same order
// and hit shared matches within their first few swipes.
function seededShuffle(items, seed) {
  const arr = items.slice();
  let s = seed >>> 0;
  const nextRand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function formatDuration(mins) {
  if (!mins || !Number.isFinite(mins)) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setPosterImage(imgEl, url, altText) {
  if (!imgEl) return;
  imgEl.alt = altText || '';
  if (url) {
    imgEl.classList.remove('is-fallback-icon');
    imgEl.onerror = () => {
      imgEl.onerror = null;
      imgEl.classList.add('is-fallback-icon');
      imgEl.src = './icon.svg';
    };
    imgEl.src = url;
  } else {
    imgEl.onerror = null;
    imgEl.classList.add('is-fallback-icon');
    imgEl.src = './icon.svg';
  }
}

const state = {
  uid: null,
  userName: localStorage.getItem(STORAGE_NAME_KEY)?.trim() || '',
  nameKey: '',
  authReady: false,
  subscribed: false,
  syncOnline: false,
  catalogLoaded: false,
  initialVotesLoaded: false,

  baseMovies: [],
  customMovies: [],
  profiles: [],
  votes: [],
  watchedMap: new Map(),

  // Local undo stack (array of movieIds swiped in this session)
  undoStack: [],
  undoBusy: false,
  // Local optimistic overrides so swipes feel instant before Firestore roundtrip
  optimisticVotes: new Map(), // movieId -> 'like' | 'pass' | null (deleted)

  // Deck render guard so remote snapshots never tear down a card mid-drag
  renderedDeckKey: '',
  pendingDeckRender: false,

  activeTab: 'swipe',
  matchesSubtab: 'unwatched',
  activeGenre: 'Todas',
  filterDrawerOpen: false,

  knownMatchIds: new Set(),
  pendingMatchQueue: [],
  showingMatchModal: false,
  detailMovieId: null,
  detailSource: 'swipe',
  pendingDeleteCustomId: null,
  rouletteBusy: false,
};

state.nameKey = normalizeNameKey(state.userName);

// ==================== DOM REFS ====================
const els = {
  onboardingScreen: document.getElementById('onboarding-screen'),
  onboardingPresence: document.getElementById('onboarding-presence'),
  onboardingPresenceText: document.getElementById('onboarding-presence-text'),
  onboardingForm: document.getElementById('onboarding-form'),
  nameInput: document.getElementById('name-input'),
  nameError: document.getElementById('name-error'),
  btnEnter: document.getElementById('btn-enter'),
  btnEnterLabel: document.getElementById('btn-enter-label'),
  onboardingSyncNote: document.getElementById('onboarding-sync-note'),

  appShell: document.getElementById('app-shell'),
  btnProfile: document.getElementById('btn-profile'),
  userAvatar: document.getElementById('user-avatar'),
  userNameLabel: document.getElementById('user-name-label'),
  partnerStatus: document.getElementById('partner-status'),
  btnToggleFilters: document.getElementById('btn-toggle-filters'),
  filterActiveDot: document.getElementById('filter-active-dot'),
  btnOpenAdd: document.getElementById('btn-open-add'),

  filterDrawer: document.getElementById('filter-drawer'),
  genrePills: document.getElementById('genre-pills'),
  activeFilterBar: document.getElementById('active-filter-bar'),
  activeFilterLabel: document.getElementById('active-filter-label'),
  btnClearFilter: document.getElementById('btn-clear-filter'),

  swipeView: document.getElementById('swipe-view'),
  deckLoading: document.getElementById('deck-loading'),
  cardStack: document.getElementById('card-stack'),
  deckEmpty: document.getElementById('deck-empty'),
  emptyDeckTitle: document.getElementById('empty-deck-title'),
  emptyDeckBody: document.getElementById('empty-deck-body'),
  btnEmptyClearFilter: document.getElementById('btn-empty-clear-filter'),
  btnEmptyGoMatches: document.getElementById('btn-empty-go-matches'),
  btnEmptyAddMovie: document.getElementById('btn-empty-add-movie'),
  btnEmptyReset: document.getElementById('btn-empty-reset'),

  btnUndo: document.getElementById('btn-undo'),
  btnPass: document.getElementById('btn-pass'),
  btnLike: document.getElementById('btn-like'),
  btnInfo: document.getElementById('btn-info'),

  matchesView: document.getElementById('matches-view'),
  matchesSummary: document.getElementById('matches-summary'),
  btnRoulette: document.getElementById('btn-roulette'),
  subtabs: document.querySelectorAll('.subtab'),
  countUnwatched: document.getElementById('count-unwatched'),
  countWatched: document.getElementById('count-watched'),
  countMyLikes: document.getElementById('count-mylikes'),
  matchesList: document.getElementById('matches-list'),
  matchesEmpty: document.getElementById('matches-empty'),
  matchesEmptyTitle: document.getElementById('matches-empty-title'),
  matchesEmptyBody: document.getElementById('matches-empty-body'),
  btnMatchesGoSwipe: document.getElementById('btn-matches-go-swipe'),
  btnMatchesShare: document.getElementById('btn-matches-share'),

  navSwipe: document.getElementById('nav-swipe'),
  navMatches: document.getElementById('nav-matches'),
  navMatchBadge: document.getElementById('nav-match-badge'),

  matchModal: document.getElementById('match-modal'),
  matchModalSub: document.getElementById('match-modal-sub'),
  matchModalPoster: document.getElementById('match-modal-poster'),
  matchModalMovie: document.getElementById('match-modal-movie'),
  matchModalMeta: document.getElementById('match-modal-meta'),
  btnMatchViewList: document.getElementById('btn-match-view-list'),
  btnMatchContinue: document.getElementById('btn-match-continue'),

  rouletteModal: document.getElementById('roulette-modal'),
  roulettePosterFrame: document.getElementById('roulette-poster-frame'),
  roulettePoster: document.getElementById('roulette-poster'),
  rouletteMovieTitle: document.getElementById('roulette-movie-title'),
  rouletteMovieMeta: document.getElementById('roulette-movie-meta'),
  btnRouletteAgain: document.getElementById('btn-roulette-again'),
  btnRouletteClose: document.getElementById('btn-roulette-close'),

  detailSheet: document.getElementById('detail-sheet'),
  btnCloseDetail: document.getElementById('btn-close-detail'),
  detailPoster: document.getElementById('detail-poster'),
  detailTitle: document.getElementById('detail-title'),
  detailOriginal: document.getElementById('detail-original'),
  detailMeta: document.getElementById('detail-meta'),
  detailGenres: document.getElementById('detail-genres'),
  detailLikesBanner: document.getElementById('detail-likes-banner'),
  detailSynopsis: document.getElementById('detail-synopsis'),
  detailDirectorWrap: document.getElementById('detail-director-wrap'),
  detailDirector: document.getElementById('detail-director'),
  detailDeleteWrap: document.getElementById('detail-delete-wrap'),
  btnDeleteCustomMovie: document.getElementById('btn-delete-custom-movie'),
  detailFooter: document.getElementById('detail-footer'),

  addMovieSheet: document.getElementById('add-movie-sheet'),
  btnCloseAdd: document.getElementById('btn-close-add'),
  addMovieForm: document.getElementById('add-movie-form'),
  addYear: document.getElementById('add-year'),
  addMovieError: document.getElementById('add-movie-error'),
  btnSubmitMovie: document.getElementById('btn-submit-movie'),

  profileSheet: document.getElementById('profile-sheet'),
  btnCloseProfile: document.getElementById('btn-close-profile'),
  profileNameForm: document.getElementById('profile-name-form'),
  profileNameInput: document.getElementById('profile-name-input'),
  profileNameError: document.getElementById('profile-name-error'),
  roomParticipantsList: document.getElementById('room-participants-list'),
  btnShareLink: document.getElementById('btn-share-link'),
  btnAskReset: document.getElementById('btn-ask-reset'),
  resetConfirmBox: document.getElementById('reset-confirm-box'),
  btnCancelReset: document.getElementById('btn-cancel-reset'),
  btnConfirmReset: document.getElementById('btn-confirm-reset'),

  toast: document.getElementById('toast'),
};

let toastTimer = null;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2400);
}

async function shareRoomLink() {
  const url = `${window.location.origin}${window.location.pathname}`;
  try {
    if (navigator.share) {
      await navigator.share({
        title: 'CineMatch',
        text: 'Entra a elegir películas juntos en CineMatch',
        url,
      });
      return;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      showToast('Enlace copiado al portapapeles');
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
  }
  showToast(url);
}

// ==================== DERIVED DATA ====================
function getAllMovies() {
  return [...state.customMovies, ...state.baseMovies];
}

function getMovieMap() {
  const map = new Map();
  for (const m of getAllMovies()) map.set(m.id, m);
  return map;
}

function buildProfileByUidMap() {
  const map = new Map();
  for (const p of state.profiles) {
    if (p.uid && p.nameKey) {
      map.set(p.uid, { name: p.name, nameKey: p.nameKey });
    }
  }
  return map;
}

/**
 * Computes effective vote state per movie across all participants, deduplicated by
 * resolved nameKey so the same person renaming or switching devices won't self-match.
 */
function computeVoteIndex() {
  const byMovie = new Map(); // movieId -> Map(nameKey -> { name, choice, uid, updatedAtMs })
  const profileByUid = buildProfileByUidMap();

  for (const v of state.votes) {
    if (!v.movieId) continue;
    const liveProfile = profileByUid.get(v.uid);
    const effectiveNameKey = liveProfile?.nameKey || v.nameKey;
    const effectiveName = liveProfile?.name || v.userName || effectiveNameKey;
    if (!effectiveNameKey) continue;

    if (!byMovie.has(v.movieId)) byMovie.set(v.movieId, new Map());
    const movieBucket = byMovie.get(v.movieId);
    const existing = movieBucket.get(effectiveNameKey);
    if (!existing || (v.updatedAtMs || 0) >= (existing.updatedAtMs || 0)) {
      movieBucket.set(effectiveNameKey, {
        name: effectiveName,
        nameKey: effectiveNameKey,
        choice: v.choice,
        uid: v.uid,
        updatedAtMs: v.updatedAtMs || 0,
      });
    }
  }

  // Apply optimistic local overrides for the current user
  if (state.nameKey) {
    for (const [movieId, choice] of state.optimisticVotes.entries()) {
      if (!byMovie.has(movieId)) byMovie.set(movieId, new Map());
      const movieBucket = byMovie.get(movieId);
      if (choice === null) {
        movieBucket.delete(state.nameKey);
      } else {
        movieBucket.set(state.nameKey, {
          name: state.userName,
          nameKey: state.nameKey,
          choice,
          uid: state.uid,
          updatedAtMs: Date.now(),
        });
      }
    }
  }

  return byMovie;
}

function getParticipantVoteCounts() {
  const counts = new Map(); // nameKey -> { total, likes }
  const voteIndex = computeVoteIndex();

  for (const bucket of voteIndex.values()) {
    for (const entry of bucket.values()) {
      const cur = counts.get(entry.nameKey) || { total: 0, likes: 0 };
      cur.total += 1;
      if (entry.choice === 'like') cur.likes += 1;
      counts.set(entry.nameKey, cur);
    }
  }
  return counts;
}

function getMatchesAndLikes() {
  const movieMap = getMovieMap();
  const voteIndex = computeVoteIndex();
  const matches = [];
  const myLikes = [];

  for (const [movieId, bucket] of voteIndex.entries()) {
    const movie = movieMap.get(movieId);
    if (!movie) continue;

    const likers = [];
    let latestLikeMs = 0;
    let iLiked = false;

    for (const entry of bucket.values()) {
      if (entry.choice === 'like') {
        likers.push(entry);
        if (entry.updatedAtMs > latestLikeMs) latestLikeMs = entry.updatedAtMs;
        if (entry.nameKey === state.nameKey) iLiked = true;
      }
    }

    const isWatched = Boolean(state.watchedMap.get(movieId)?.watched);

    if (likers.length >= 2) {
      matches.push({
        movie,
        likers,
        matchedAtMs: latestLikeMs,
        watched: isWatched,
      });
    }

    if (iLiked) {
      myLikes.push({
        movie,
        likers,
        isMatch: likers.length >= 2,
        likedAtMs: bucket.get(state.nameKey)?.updatedAtMs || 0,
        watched: isWatched,
      });
    }
  }

  matches.sort((a, b) => b.matchedAtMs - a.matchedAtMs);
  myLikes.sort((a, b) => b.likedAtMs - a.likedAtMs);

  return { matches, myLikes, voteIndex };
}

function getRemainingDeck() {
  const voteIndex = computeVoteIndex();
  const all = getAllMovies();

  return all.filter((movie) => {
    const bucket = voteIndex.get(movie.id);
    if (bucket && state.nameKey && bucket.has(state.nameKey)) {
      return false;
    }

    if (state.activeGenre === 'Todas') return true;
    if (state.activeGenre === 'Agregadas') return Boolean(movie.isCustom);
    return Array.isArray(movie.genres) && movie.genres.includes(state.activeGenre);
  });
}

function getUniqueParticipants() {
  const map = new Map();
  const profileByUid = buildProfileByUidMap();

  for (const p of state.profiles) {
    if (!p.nameKey) continue;
    const prev = map.get(p.nameKey);
    if (!prev || (p.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
      map.set(p.nameKey, { name: p.name, nameKey: p.nameKey, uid: p.uid });
    }
  }

  for (const v of state.votes) {
    const live = profileByUid.get(v.uid);
    const nk = live?.nameKey || v.nameKey;
    const nm = live?.name || v.userName || nk;
    if (!nk) continue;
    if (!map.has(nk)) {
      map.set(nk, { name: nm, nameKey: nk, uid: v.uid });
    }
  }
  return Array.from(map.values());
}

// ==================== SWIPE CONTROLLER ====================
const swipeCtrl = new SwipeDeckController({
  onSwipe: (movie, choice) => {
    commitSwipe(movie, choice);
  },
  onTap: (movie) => {
    if (movie) openDetailSheet(movie.id, 'swipe');
  },
  onIdle: () => {
    if (state.pendingDeckRender) {
      state.pendingDeckRender = false;
      renderDeck();
    }
  },
});

async function commitSwipe(movie, choice) {
  if (!movie || !state.nameKey) return;

  state.optimisticVotes.set(movie.id, choice);
  state.undoStack.push(movie.id);
  state.renderedDeckKey = '';
  renderAll();
  if (choice === 'like') {
    checkForNewMatches(true);
  }

  try {
    await recordVote({
      movieId: movie.id,
      choice,
      userName: state.userName,
      nameKey: state.nameKey,
    });
  } catch (err) {
    console.error('Error saving vote:', err);
    state.optimisticVotes.delete(movie.id);
    state.undoStack = state.undoStack.filter((id) => id !== movie.id);
    state.knownMatchIds.delete(movie.id);
    state.renderedDeckKey = '';
    showToast('No se pudo guardar el voto. Revisa tu conexión.');
    renderAll();
  }
}

async function handleUndo() {
  if (state.undoBusy || swipeCtrl.isBusy()) return;
  const lastMovieId = state.undoStack.pop();
  if (!lastMovieId) return;

  state.undoBusy = true;
  state.knownMatchIds.delete(lastMovieId);
  state.optimisticVotes.set(lastMovieId, null);
  state.renderedDeckKey = '';
  renderAll();

  try {
    await removeVote(lastMovieId);
    showToast('Último voto deshecho');
  } catch (err) {
    console.error('Error undoing vote:', err);
    state.optimisticVotes.delete(lastMovieId);
    state.renderedDeckKey = '';
    showToast('No se pudo deshacer el voto.');
    renderAll();
  } finally {
    state.undoBusy = false;
  }
}

// ==================== MATCH DETECTION ====================
function checkForNewMatches(allowCelebrate) {
  const { matches } = getMatchesAndLikes();

  if (!state.initialVotesLoaded) {
    return;
  }

  for (const item of matches) {
    if (!state.knownMatchIds.has(item.movie.id)) {
      state.knownMatchIds.add(item.movie.id);
      if (allowCelebrate && state.userName) {
        state.pendingMatchQueue.push(item);
      }
    }
  }

  if (allowCelebrate && !state.showingMatchModal && state.pendingMatchQueue.length > 0) {
    showNextMatchModal();
  }
}

function showNextMatchModal() {
  const next = state.pendingMatchQueue.shift();
  if (!next) {
    state.showingMatchModal = false;
    return;
  }
  state.showingMatchModal = true;

  const { movie, likers } = next;
  const others = likers.filter((l) => l.nameKey !== state.nameKey).map((l) => l.name);
  const partnerText = others.length > 0 ? others.join(', ') : likers.map((l) => l.name).join(' y ');

  els.matchModalSub.textContent = others.length > 0
    ? `Tú y ${partnerText} quieren ver esta película.`
    : `${partnerText} quieren ver esta película.`;

  setPosterImage(els.matchModalPoster, movie.poster, movie.title);

  els.matchModalMovie.textContent = movie.title;
  els.matchModalMeta.textContent = [movie.year, formatDuration(movie.duration), movie.genres?.[0]]
    .filter(Boolean)
    .join(' · ');

  els.matchModal.classList.remove('hidden');

  els.navMatchBadge.classList.remove('pulse');
  void els.navMatchBadge.offsetWidth;
  els.navMatchBadge.classList.add('pulse');
}

function closeMatchModal(goToMatches) {
  els.matchModal.classList.add('hidden');
  state.showingMatchModal = false;
  if (goToMatches) {
    state.pendingMatchQueue = [];
    setMatchesSubtab('unwatched');
    setActiveTab('matches');
  } else if (state.pendingMatchQueue.length > 0) {
    window.setTimeout(showNextMatchModal, 200);
  }
}

// ==================== RENDERING ====================
function renderOnboardingPresence() {
  const participants = getUniqueParticipants();
  const others = participants.filter((p) => p.nameKey !== state.nameKey);
  if (others.length > 0) {
    const counts = getParticipantVoteCounts();
    const names = others.map((p) => p.name).join(' y ');
    const totalOtherVotes = others.reduce((acc, p) => acc + (counts.get(p.nameKey)?.total || 0), 0);
    const verb = others.length === 1 ? 'ya está en la sala' : 'ya están en la sala';

    els.onboardingPresenceText.textContent = totalOtherVotes > 0
      ? `${names} ${verb} · ${totalOtherVotes} ${totalOtherVotes === 1 ? 'voto' : 'votos'}`
      : `${names} ${verb}`;
    els.onboardingPresence.classList.remove('hidden');
  } else {
    els.onboardingPresence.classList.add('hidden');
  }
}

function renderHeader() {
  const initial = (state.userName || '?').trim().charAt(0).toUpperCase();
  els.userAvatar.textContent = initial;
  els.userNameLabel.textContent = state.userName || 'Invitado';

  const participants = getUniqueParticipants();
  const others = participants.filter((p) => p.nameKey !== state.nameKey);

  if (others.length > 0) {
    els.partnerStatus.textContent = `con ${others.map((p) => p.name).join(', ')}`;
    els.partnerStatus.classList.add('is-paired');
  } else if (state.syncOnline) {
    els.partnerStatus.textContent = 'Esperando a la otra persona';
    els.partnerStatus.classList.remove('is-paired');
  } else {
    els.partnerStatus.textContent = 'Conectando…';
    els.partnerStatus.classList.remove('is-paired');
  }

  const isSwipeTab = state.activeTab === 'swipe';
  const isFiltered = state.activeGenre !== 'Todas';
  els.btnToggleFilters.classList.toggle('hidden', !isSwipeTab);
  els.filterActiveDot.classList.toggle('hidden', !isFiltered);
  els.btnToggleFilters.classList.toggle('is-active', state.filterDrawerOpen || isFiltered);
  els.btnToggleFilters.setAttribute('aria-expanded', String(state.filterDrawerOpen));

  const showFilterBar = isSwipeTab && isFiltered && !state.filterDrawerOpen;
  els.activeFilterBar.classList.toggle('hidden', !showFilterBar);
  if (showFilterBar) {
    els.activeFilterLabel.textContent = `Género: ${state.activeGenre}`;
  }
  els.filterDrawer.classList.toggle('hidden', !(isSwipeTab && state.filterDrawerOpen));
}

function renderGenrePills() {
  const list = state.customMovies.length > 0 ? [...GENRES, 'Agregadas'] : GENRES;
  if (!list.includes(state.activeGenre)) {
    state.activeGenre = 'Todas';
  }
  const prevScroll = els.genrePills.scrollLeft;
  els.genrePills.innerHTML = list
    .map(
      (genre) => `
      <button
        type="button"
        class="genre-pill ${state.activeGenre === genre ? 'is-active' : ''}"
        data-genre="${escapeHtml(genre)}"
      >${escapeHtml(genre)}</button>
    `
    )
    .join('');
  els.genrePills.scrollLeft = prevScroll;
}

function createMovieCardEl(movie, isTop, remainingCount) {
  const card = document.createElement('article');
  card.className = `movie-card ${isTop ? 'is-top' : 'is-back'}`;
  card.dataset.movieId = movie.id;

  const posterHtml = movie.poster
    ? `<img class="card-poster" src="${escapeHtml(movie.poster)}" alt="Póster de ${escapeHtml(movie.title)}" referrerpolicy="no-referrer" draggable="false" />`
    : `<div class="card-poster-fallback"><i class="ph ph-film-strip" aria-hidden="true"></i><span>${escapeHtml(movie.title)}</span></div>`;

  const durationText = formatDuration(movie.duration);
  const metaParts = [movie.year, durationText].filter(Boolean);
  const metaHtml = metaParts
    .map((p) => `<span>${escapeHtml(p)}</span>`)
    .join('<span class="card-meta-dot">•</span>');

  const genresHtml = (movie.genres || [])
    .slice(0, 2)
    .map((g) => `<span class="mini-tag">${escapeHtml(g)}</span>`)
    .join('');

  const customTag = movie.isCustom
    ? `<span class="mini-tag mini-tag-custom">Agregada por ${escapeHtml(movie.addedBy || 'sala')}</span>`
    : '';

  const ratingHtml = Number.isFinite(Number(movie.rating)) && Number(movie.rating) > 0
    ? `<span class="rating-pill"><i class="ph-fill ph-star" aria-hidden="true"></i>${Number(movie.rating).toFixed(1)}</span>`
    : '<span></span>';

  const remainingHtml = isTop
    ? `<span class="remaining-pill">${remainingCount} ${remainingCount === 1 ? 'restante' : 'restantes'}</span>`
    : '';

  card.innerHTML = `
    ${posterHtml}
    <div class="card-scrim"></div>
    <div class="card-top-badges">
      ${ratingHtml}
      ${remainingHtml}
    </div>
    <div class="swipe-stamp stamp-like" aria-hidden="true">ME GUSTA</div>
    <div class="swipe-stamp stamp-nope" aria-hidden="true">PASO</div>
    <div class="card-content">
      <h2 class="card-title">${escapeHtml(movie.title)}</h2>
      <div class="card-meta">${metaHtml}</div>
      <div class="card-genres">${genresHtml}${customTag}</div>
      ${isTop ? '<p class="card-tap-cue"><i class="ph ph-info" aria-hidden="true"></i>Toca la tarjeta para leer sinopsis</p>' : ''}
    </div>
  `;

  const img = card.querySelector('.card-poster');
  if (img) {
    img.addEventListener('error', () => {
      const fb = document.createElement('div');
      fb.className = 'card-poster-fallback';
      fb.innerHTML = `<i class="ph ph-film-strip" aria-hidden="true"></i><span>${escapeHtml(movie.title)}</span>`;
      img.replaceWith(fb);
    });
  }

  return card;
}

function renderDeck() {
  if (!state.catalogLoaded || !state.initialVotesLoaded) {
    els.deckLoading.classList.remove('hidden');
    els.cardStack.classList.add('hidden');
    els.deckEmpty.classList.add('hidden');
    setActionButtonsEnabled(false);
    return;
  }

  // Never tear down cards mid-drag or mid-flyOut when a remote Firestore snapshot arrives
  if (swipeCtrl.isBusy()) {
    state.pendingDeckRender = true;
    return;
  }

  els.deckLoading.classList.add('hidden');

  const deck = getRemainingDeck();
  const topMovie = deck[0] || null;
  const secondMovie = deck[1] || null;
  const nextDeckKey = `${topMovie?.id || ''}|${secondMovie?.id || ''}`;

  if (!topMovie) {
    state.renderedDeckKey = '__empty__';
    swipeCtrl.detach();
    els.cardStack.classList.add('hidden');
    els.cardStack.innerHTML = '';
    els.deckEmpty.classList.remove('hidden');

    const isFiltered = state.activeGenre !== 'Todas';
    els.emptyDeckTitle.textContent = isFiltered
      ? `Sin más películas de ${state.activeGenre}`
      : 'Votaste todo el catálogo';
    els.emptyDeckBody.textContent = isFiltered
      ? 'Prueba otro género, revisa tus Matches o agrega una película nueva.'
      : 'Revisa tus Matches con tu pareja o agrega películas nuevas a la sala.';
    els.btnEmptyClearFilter.classList.toggle('hidden', !isFiltered);
    setActionButtonsEnabled(false);
    return;
  }

  els.deckEmpty.classList.add('hidden');
  els.cardStack.classList.remove('hidden');

  // If the top two cards are already mounted, keep them untouched (zero flicker!)
  // and only refresh the remaining pill and action button states.
  if (state.renderedDeckKey === nextDeckKey && els.cardStack.querySelector('.movie-card.is-top')) {
    const pill = els.cardStack.querySelector('.movie-card.is-top .remaining-pill');
    if (pill) {
      pill.textContent = `${deck.length} ${deck.length === 1 ? 'restante' : 'restantes'}`;
    }
    setActionButtonsEnabled(true);
    return;
  }

  state.renderedDeckKey = nextDeckKey;
  els.cardStack.innerHTML = '';

  let backCardEl = null;
  if (secondMovie) {
    backCardEl = createMovieCardEl(secondMovie, false, deck.length - 1);
    els.cardStack.appendChild(backCardEl);
  }

  const topCardEl = createMovieCardEl(topMovie, true, deck.length);
  els.cardStack.appendChild(topCardEl);

  swipeCtrl.attach(topCardEl, backCardEl, topMovie);
  setActionButtonsEnabled(true);

  if (deck[2]?.poster) {
    const preload = new Image();
    preload.referrerPolicy = 'no-referrer';
    preload.src = deck[2].poster;
  }
}

function setActionButtonsEnabled(hasCard) {
  els.btnPass.disabled = !hasCard;
  els.btnLike.disabled = !hasCard;
  els.btnInfo.disabled = !hasCard;
  els.btnUndo.disabled = state.undoStack.length === 0;
}

function setMatchesSubtab(subtab) {
  state.matchesSubtab = subtab;
  els.subtabs.forEach((t) => {
    const active = t.dataset.subtab === subtab;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', String(active));
  });
}

function renderMatches() {
  const { matches, myLikes } = getMatchesAndLikes();
  const unwatched = matches.filter((m) => !m.watched);
  const watched = matches.filter((m) => m.watched);

  els.countUnwatched.textContent = String(unwatched.length);
  els.countWatched.textContent = String(watched.length);
  els.countMyLikes.textContent = String(myLikes.length);

  const badgeCount = matches.length;
  els.navMatchBadge.textContent = String(badgeCount);
  els.navMatchBadge.classList.toggle('hidden', badgeCount === 0);

  els.matchesSummary.textContent = matches.length === 0
    ? 'Películas que ambos quieren ver'
    : `${matches.length} ${matches.length === 1 ? 'coincidencia' : 'coincidencias'} · ${unwatched.length} por ver`;

  els.btnRoulette.classList.toggle('hidden', unwatched.length < 2);

  let items = [];
  if (state.matchesSubtab === 'unwatched') items = unwatched;
  else if (state.matchesSubtab === 'watched') items = watched;
  else items = myLikes;

  if (items.length === 0) {
    els.matchesList.innerHTML = '';
    els.matchesList.classList.add('hidden');
    els.matchesEmpty.classList.remove('hidden');

    if (state.matchesSubtab === 'unwatched') {
      els.matchesEmptyTitle.textContent = watched.length > 0 ? 'Ya vieron todos sus matches' : 'Aún no hay matches';
      els.matchesEmptyBody.textContent = watched.length > 0
        ? 'Sigan deslizando películas nuevas para elegir la próxima noche de cine.'
        : 'Cuando ambos le den Me gusta a la misma película, aparecerá aquí al instante.';
    } else if (state.matchesSubtab === 'watched') {
      els.matchesEmptyTitle.textContent = 'Sin películas vistas aún';
      els.matchesEmptyBody.textContent = 'Toca el botón de check en cualquier match cuando ya la hayan visto.';
    } else {
      els.matchesEmptyTitle.textContent = 'Aún no das Me gusta';
      els.matchesEmptyBody.textContent = 'Desliza a la derecha las películas que se te antojen ver.';
    }
    return;
  }

  els.matchesEmpty.classList.add('hidden');
  els.matchesList.classList.remove('hidden');

  els.matchesList.innerHTML = items
    .map((entry) => {
      const m = entry.movie;
      const isMatch = state.matchesSubtab !== 'mylikes' || entry.isMatch;
      const namesText = entry.likers.map((l) => l.name).join(' y ');
      const posterHtml = m.poster
        ? `<img class="match-thumb" src="${escapeHtml(m.poster)}" alt="${escapeHtml(m.title)}" referrerpolicy="no-referrer" loading="lazy" />`
        : `<div class="match-thumb-fallback"><i class="ph ph-film-strip" aria-hidden="true"></i></div>`;

      const statusHtml = isMatch
        ? `<span class="match-who"><i class="ph-fill ph-heart" aria-hidden="true"></i>${escapeHtml(namesText)}</span>`
        : `<span class="match-who is-pending"><i class="ph ph-clock" aria-hidden="true"></i>Esperando voto</span>`;

      const watchedBtn = isMatch
        ? `<button type="button" class="watched-toggle ${entry.watched ? 'is-watched' : ''}" data-toggle-watched="${escapeHtml(m.id)}" aria-label="${entry.watched ? 'Marcar como pendiente' : 'Marcar como ya vista'}" title="${entry.watched ? 'Ya la vimos' : 'Marcar como vista'}">
             <i class="ph ${entry.watched ? 'ph-check-circle' : 'ph-check'}" aria-hidden="true"></i>
           </button>`
        : '';

      return `
        <article class="match-row" data-open-detail="${escapeHtml(m.id)}">
          ${posterHtml}
          <div class="match-info">
            <h3 class="match-title">${escapeHtml(m.title)}</h3>
            <div class="match-meta">
              ${m.rating ? `<span class="star-inline">★ ${Number(m.rating).toFixed(1)}</span><span>·</span>` : ''}
              <span>${escapeHtml(m.year || '')}</span>
              ${m.duration ? `<span>·</span><span>${escapeHtml(formatDuration(m.duration))}</span>` : ''}
            </div>
            ${statusHtml}
          </div>
          ${watchedBtn}
        </article>
      `;
    })
    .join('');

  // Attach fallback onerror to lazy thumbnails so broken custom URLs degrade gracefully
  els.matchesList.querySelectorAll('.match-thumb').forEach((img) => {
    img.addEventListener('error', () => {
      const fb = document.createElement('div');
      fb.className = 'match-thumb-fallback';
      fb.innerHTML = '<i class="ph ph-film-strip" aria-hidden="true"></i>';
      img.replaceWith(fb);
    });
  });
}

function renderProfileParticipants() {
  const participants = getUniqueParticipants();
  if (participants.length === 0) {
    els.roomParticipantsList.innerHTML = '<p class="field-hint">Aún no hay otros participantes registrados.</p>';
    return;
  }

  const counts = getParticipantVoteCounts();

  els.roomParticipantsList.innerHTML = participants
    .map((p) => {
      const stats = counts.get(p.nameKey) || { total: 0, likes: 0 };
      const isMe = p.nameKey === state.nameKey;
      return `
        <div class="participant-row">
          <div class="participant-left">
            <span class="user-avatar">${escapeHtml(p.name.charAt(0).toUpperCase())}</span>
            <div>
              <div class="participant-name">${escapeHtml(p.name)} ${isMe ? '<span class="participant-you">(tú)</span>' : ''}</div>
            </div>
          </div>
          <span class="participant-stats">
            <span>${stats.total} ${stats.total === 1 ? 'voto' : 'votos'} · ${stats.likes}</span>
            <i class="ph-fill ph-heart heart-inline" aria-hidden="true"></i>
          </span>
        </div>
      `;
    })
    .join('');
}

function renderAll() {
  renderOnboardingPresence();
  if (!state.userName) return;
  renderHeader();
  renderGenrePills();
  renderDeck();
  renderMatches();
  if (!els.profileSheet.classList.contains('hidden')) {
    renderProfileParticipants();
  }
}

// ==================== NAVIGATION & SHEETS ====================
function setActiveTab(tab) {
  state.activeTab = tab;
  const isSwipe = tab === 'swipe';

  els.swipeView.classList.toggle('hidden', !isSwipe);
  els.matchesView.classList.toggle('hidden', isSwipe);

  els.navSwipe.classList.toggle('is-active', isSwipe);
  els.navMatches.classList.toggle('is-active', !isSwipe);
  els.navSwipe.setAttribute('aria-current', isSwipe ? 'page' : 'false');
  els.navMatches.setAttribute('aria-current', !isSwipe ? 'page' : 'false');

  renderHeader();
  if (!isSwipe) renderMatches();
}

function openDetailSheet(movieId, source) {
  const movie = getMovieMap().get(movieId);
  if (!movie) return;

  state.detailMovieId = movieId;
  state.detailSource = source;
  state.pendingDeleteCustomId = null;

  setPosterImage(els.detailPoster, movie.poster, movie.title);
  els.detailTitle.textContent = movie.title;

  if (movie.originalTitle && movie.originalTitle.toLowerCase() !== movie.title.toLowerCase()) {
    els.detailOriginal.textContent = movie.originalTitle;
    els.detailOriginal.classList.remove('hidden');
  } else {
    els.detailOriginal.classList.add('hidden');
  }

  const metaBits = [];
  if (movie.rating) metaBits.push(`<span>★ ${Number(movie.rating).toFixed(1)}</span>`);
  if (movie.year) metaBits.push(`<span>${escapeHtml(movie.year)}</span>`);
  if (movie.duration) metaBits.push(`<span>${escapeHtml(formatDuration(movie.duration))}</span>`);
  els.detailMeta.innerHTML = metaBits.join('<span>·</span>');

  els.detailGenres.innerHTML = (movie.genres || [])
    .map((g) => `<span class="mini-tag">${escapeHtml(g)}</span>`)
    .join('');

  els.detailSynopsis.textContent = movie.synopsis || 'Sin sinopsis registrada.';

  if (movie.director) {
    els.detailDirector.textContent = movie.director;
    els.detailDirectorWrap.classList.remove('hidden');
  } else {
    els.detailDirectorWrap.classList.add('hidden');
  }

  // Allow creator to delete their own custom movie cleanly
  const canDeleteCustom = Boolean(movie.isCustom && state.uid && movie.addedByUid === state.uid);
  els.detailDeleteWrap.classList.toggle('hidden', !canDeleteCustom);
  els.btnDeleteCustomMovie.textContent = 'Eliminar esta película de la sala';

  // Show who liked it ONLY when viewing from Matches/Likes or after voting (never spoil before swiping!)
  const voteBucket = computeVoteIndex().get(movieId);
  const likers = voteBucket ? Array.from(voteBucket.values()).filter((v) => v.choice === 'like') : [];
  const iVoted = Boolean(voteBucket && state.nameKey && voteBucket.has(state.nameKey));

  if ((source === 'matches' || iVoted) && likers.length > 0) {
    const label = likers.length >= 2
      ? `¡Es Match! Le gustó a ${likers.map((l) => l.name).join(' y ')}.`
      : `Le gustó a ${likers.map((l) => l.name).join(', ')}.`;
    els.detailLikesBanner.innerHTML = `<i class="ph-fill ph-heart" aria-hidden="true"></i><span>${escapeHtml(label)}</span>`;
    els.detailLikesBanner.classList.remove('hidden');
  } else {
    els.detailLikesBanner.classList.add('hidden');
  }

  if (source === 'swipe') {
    els.detailFooter.innerHTML = `
      <button type="button" class="btn btn-secondary" data-detail-action="pass">No me gusta</button>
      <button type="button" class="btn btn-primary" data-detail-action="like">Me gusta</button>
    `;
  } else if (likers.length >= 2) {
    const isWatched = Boolean(state.watchedMap.get(movieId)?.watched);
    els.detailFooter.innerHTML = `
      <button type="button" class="btn ${isWatched ? 'btn-secondary' : 'btn-primary'}" data-detail-action="toggle-watched">
        ${isWatched ? 'Marcar como pendiente' : 'Marcar como ya vista'}
      </button>
    `;
  } else {
    els.detailFooter.innerHTML = `
      <button type="button" class="btn btn-secondary" data-detail-action="close">Cerrar</button>
    `;
  }

  els.detailSheet.classList.remove('hidden');
}

function closeDetailSheet() {
  els.detailSheet.classList.add('hidden');
  state.detailMovieId = null;
  state.pendingDeleteCustomId = null;
}

function closeTopmostOverlay() {
  if (!els.matchModal.classList.contains('hidden')) {
    closeMatchModal(false);
    return true;
  }
  if (!els.rouletteModal.classList.contains('hidden')) {
    if (!state.rouletteBusy) els.rouletteModal.classList.add('hidden');
    return true;
  }
  if (!els.detailSheet.classList.contains('hidden')) {
    closeDetailSheet();
    return true;
  }
  if (!els.addMovieSheet.classList.contains('hidden')) {
    els.addMovieSheet.classList.add('hidden');
    return true;
  }
  if (!els.profileSheet.classList.contains('hidden')) {
    els.profileSheet.classList.add('hidden');
    return true;
  }
  return false;
}

// ==================== RANDOM MATCH ROULETTE ====================
function startRoulette() {
  const { matches } = getMatchesAndLikes();
  const pool = matches.filter((m) => !m.watched);
  if (pool.length === 0 || state.rouletteBusy) return;

  state.rouletteBusy = true;
  els.rouletteModal.classList.remove('hidden');
  els.btnRouletteAgain.disabled = true;
  els.roulettePosterFrame.classList.add('is-spinning');

  const showCandidate = (item) => {
    setPosterImage(els.roulettePoster, item.movie.poster, item.movie.title);
    els.rouletteMovieTitle.textContent = item.movie.title;
    els.rouletteMovieMeta.textContent = [item.movie.year, formatDuration(item.movie.duration), item.movie.genres?.[0]]
      .filter(Boolean)
      .join(' · ');
  };

  let step = 0;
  const totalSteps = 12;
  const winner = pool[Math.floor(Math.random() * pool.length)];

  const tick = () => {
    step += 1;
    if (step < totalSteps) {
      const randomPick = pool[Math.floor(Math.random() * pool.length)];
      showCandidate(randomPick);
      window.setTimeout(tick, 65 + step * 12);
    } else {
      showCandidate(winner);
      els.roulettePosterFrame.classList.remove('is-spinning');
      els.btnRouletteAgain.disabled = false;
      state.rouletteBusy = false;
    }
  };

  tick();
}

// ==================== ROOM SUBSCRIPTION ====================
function startRoomSubscription() {
  if (state.subscribed) return;
  state.subscribed = true;

  let firstVotesSnapshot = true;

  subscribeRoomData({
    onProfiles: (profiles) => {
      state.syncOnline = true;
      state.profiles = profiles;
      renderAll();
    },
    onVotes: (votes) => {
      state.syncOnline = true;
      state.votes = votes;

      for (const [movieId, optChoice] of state.optimisticVotes.entries()) {
        const serverMine = votes.find((v) => v.uid === state.uid && v.movieId === movieId);
        if ((optChoice === null && !serverMine) || (optChoice !== null && serverMine?.choice === optChoice)) {
          state.optimisticVotes.delete(movieId);
        }
      }

      if (firstVotesSnapshot) {
        firstVotesSnapshot = false;
        state.initialVotesLoaded = true;
        const { matches } = getMatchesAndLikes();
        matches.forEach((m) => state.knownMatchIds.add(m.movie.id));
        renderAll();
      } else {
        renderAll();
        checkForNewMatches(true);
      }
    },
    onWatched: (watchedMap) => {
      state.watchedMap = watchedMap;
      renderAll();
    },
    onCustomMovies: (customMovies) => {
      state.customMovies = customMovies;
      renderAll();
    },
    onError: () => {
      state.syncOnline = false;
      showToast('Conexión interrumpida. Reintentando…');
      renderHeader();
    },
  });
}

// ==================== BOOT & EVENTS ====================
function enterAppUI() {
  els.onboardingScreen.classList.add('hidden');
  els.appShell.classList.remove('hidden');
  renderAll();
}

function bindEvents() {
  const openProfileSheet = (focusReset = false) => {
    els.profileNameInput.value = state.userName;
    els.profileNameError.classList.add('hidden');
    els.resetConfirmBox.classList.toggle('hidden', !focusReset);
    els.btnAskReset.classList.toggle('hidden', focusReset);
    renderProfileParticipants();
    els.profileSheet.classList.remove('hidden');
  };

  const openAddMovieSheet = () => {
    els.addMovieError.classList.add('hidden');
    if (!els.addYear.value) {
      els.addYear.value = String(new Date().getFullYear());
    }
    els.addMovieSheet.classList.remove('hidden');
    document.getElementById('add-title').focus();
  };

  // Onboarding submit
  els.onboardingForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = els.nameInput.value.trim();
    const key = normalizeNameKey(raw);
    if (!raw || !key) {
      els.nameError.textContent = 'Escribe tu nombre para entrar.';
      els.nameError.classList.remove('hidden');
      els.nameInput.focus();
      return;
    }
    els.nameError.classList.add('hidden');
    els.btnEnter.disabled = true;
    els.btnEnterLabel.textContent = 'Entrando…';

    try {
      const user = await ensureAuth();
      state.uid = user.uid;
      state.authReady = true;
      state.syncOnline = true;
      startRoomSubscription();

      await saveUserProfile(raw);
      state.userName = raw;
      state.nameKey = key;
      localStorage.setItem(STORAGE_NAME_KEY, raw);

      const { matches } = getMatchesAndLikes();
      matches.forEach((m) => state.knownMatchIds.add(m.movie.id));

      enterAppUI();
    } catch (err) {
      console.error('Onboarding error:', err);
      els.nameError.textContent = 'No pudimos conectar con la sala. Intenta de nuevo.';
      els.nameError.classList.remove('hidden');
    } finally {
      els.btnEnter.disabled = false;
      els.btnEnterLabel.textContent = 'Entrar a votar';
    }
  });

  // Topbar actions
  els.btnToggleFilters.addEventListener('click', () => {
    state.filterDrawerOpen = !state.filterDrawerOpen;
    if (state.activeTab !== 'swipe') setActiveTab('swipe');
    renderHeader();
  });

  els.genrePills.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-genre]');
    if (!btn) return;
    state.activeGenre = btn.dataset.genre;
    state.renderedDeckKey = '';
    renderHeader();
    renderGenrePills();
    renderDeck();
  });

  const resetGenreFilter = () => {
    state.activeGenre = 'Todas';
    state.filterDrawerOpen = false;
    state.renderedDeckKey = '';
    renderHeader();
    renderGenrePills();
    renderDeck();
  };

  els.btnClearFilter.addEventListener('click', resetGenreFilter);
  els.btnEmptyClearFilter.addEventListener('click', resetGenreFilter);
  els.btnEmptyGoMatches.addEventListener('click', () => setActiveTab('matches'));
  els.btnEmptyAddMovie.addEventListener('click', openAddMovieSheet);
  els.btnEmptyReset.addEventListener('click', () => openProfileSheet(true));

  // Swipe action buttons
  els.btnPass.addEventListener('click', () => swipeCtrl.triggerSwipe('pass'));
  els.btnLike.addEventListener('click', () => swipeCtrl.triggerSwipe('like'));
  els.btnUndo.addEventListener('click', handleUndo);
  els.btnInfo.addEventListener('click', () => {
    const deck = getRemainingDeck();
    if (deck[0]) openDetailSheet(deck[0].id, 'swipe');
  });

  // Keyboard shortcuts (Escape closes overlays; arrows/space/Z control swipe deck)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closeTopmostOverlay()) {
        e.preventDefault();
      }
      return;
    }

    if (!state.userName || state.activeTab !== 'swipe') return;
    const anyOverlayOpen =
      !els.matchModal.classList.contains('hidden') ||
      !els.rouletteModal.classList.contains('hidden') ||
      !els.detailSheet.classList.contains('hidden') ||
      !els.addMovieSheet.classList.contains('hidden') ||
      !els.profileSheet.classList.contains('hidden');
    if (anyOverlayOpen) return;
    if (e.target.matches('input, textarea, select')) return;

    if (e.key === 'ArrowRight') swipeCtrl.triggerSwipe('like');
    else if (e.key === 'ArrowLeft') swipeCtrl.triggerSwipe('pass');
    else if (e.key === 'ArrowUp' || e.key === ' ') {
      const deck = getRemainingDeck();
      if (deck[0]) {
        e.preventDefault();
        openDetailSheet(deck[0].id, 'swipe');
      }
    } else if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey) {
      handleUndo();
    }
  });

  // Bottom navigation
  els.navSwipe.addEventListener('click', () => setActiveTab('swipe'));
  els.navMatches.addEventListener('click', () => setActiveTab('matches'));
  els.btnMatchesGoSwipe.addEventListener('click', () => setActiveTab('swipe'));
  els.btnMatchesShare.addEventListener('click', shareRoomLink);
  els.btnShareLink.addEventListener('click', shareRoomLink);

  // Matches subtabs
  els.subtabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      setMatchesSubtab(tab.dataset.subtab);
      renderMatches();
    });
  });

  // Matches list interactions (detail + watched toggle)
  els.matchesList.addEventListener('click', async (e) => {
    const watchedBtn = e.target.closest('[data-toggle-watched]');
    if (watchedBtn) {
      e.stopPropagation();
      const movieId = watchedBtn.dataset.toggleWatched;
      const current = Boolean(state.watchedMap.get(movieId)?.watched);
      try {
        await setMovieWatched({ movieId, watched: !current, userName: state.userName });
        showToast(!current ? 'Marcada como ya vista' : 'Devuelta a Por ver');
      } catch (err) {
        console.error('Error toggling watched:', err);
        showToast('No se pudo actualizar el estado.');
      }
      return;
    }

    const row = e.target.closest('[data-open-detail]');
    if (row) {
      openDetailSheet(row.dataset.openDetail, 'matches');
    }
  });

  // Match celebration modal
  els.btnMatchViewList.addEventListener('click', () => closeMatchModal(true));
  els.btnMatchContinue.addEventListener('click', () => closeMatchModal(false));
  els.matchModal.addEventListener('click', (e) => {
    if (e.target === els.matchModal) closeMatchModal(false);
  });

  // Roulette
  els.btnRoulette.addEventListener('click', startRoulette);
  els.btnRouletteAgain.addEventListener('click', startRoulette);
  els.btnRouletteClose.addEventListener('click', () => els.rouletteModal.classList.add('hidden'));
  els.rouletteModal.addEventListener('click', (e) => {
    if (e.target === els.rouletteModal && !state.rouletteBusy) {
      els.rouletteModal.classList.add('hidden');
    }
  });

  // Detail bottom sheet
  els.btnCloseDetail.addEventListener('click', closeDetailSheet);
  els.detailSheet.addEventListener('click', (e) => {
    if (e.target === els.detailSheet) closeDetailSheet();
  });

  els.btnDeleteCustomMovie.addEventListener('click', async () => {
    const movieId = state.detailMovieId;
    if (!movieId) return;
    if (state.pendingDeleteCustomId !== movieId) {
      state.pendingDeleteCustomId = movieId;
      els.btnDeleteCustomMovie.textContent = 'Toca de nuevo para confirmar eliminación';
      return;
    }
    els.btnDeleteCustomMovie.disabled = true;
    try {
      await deleteCustomMovie(movieId);
      state.renderedDeckKey = '';
      closeDetailSheet();
      showToast('Película eliminada de la sala');
    } catch (err) {
      console.error('Delete custom movie failed:', err);
      showToast('No se pudo eliminar la película.');
    } finally {
      els.btnDeleteCustomMovie.disabled = false;
    }
  });

  els.detailFooter.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-detail-action]');
    if (!btn || !state.detailMovieId) return;
    const action = btn.dataset.detailAction;
    const movieId = state.detailMovieId;

    if (action === 'like' || action === 'pass') {
      closeDetailSheet();
      swipeCtrl.triggerSwipe(action);
    } else if (action === 'toggle-watched') {
      const current = Boolean(state.watchedMap.get(movieId)?.watched);
      try {
        await setMovieWatched({ movieId, watched: !current, userName: state.userName });
        showToast(!current ? 'Marcada como ya vista' : 'Devuelta a Por ver');
        closeDetailSheet();
      } catch (err) {
        console.error(err);
        showToast('No se pudo actualizar.');
      }
    } else {
      closeDetailSheet();
    }
  });

  // Add movie bottom sheet
  els.btnOpenAdd.addEventListener('click', openAddMovieSheet);
  els.btnCloseAdd.addEventListener('click', () => els.addMovieSheet.classList.add('hidden'));
  els.addMovieSheet.addEventListener('click', (e) => {
    if (e.target === els.addMovieSheet) els.addMovieSheet.classList.add('hidden');
  });

  els.addMovieForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.addMovieError.classList.add('hidden');

    const formData = new FormData(els.addMovieForm);
    const title = String(formData.get('title') || '').trim();
    const genre = String(formData.get('genre') || 'Drama');
    const year = formData.get('year');
    const duration = formData.get('duration');
    const synopsis = String(formData.get('synopsis') || '').trim();
    const poster = String(formData.get('poster') || '').trim();

    if (!title) {
      els.addMovieError.textContent = 'Escribe el título de la película.';
      els.addMovieError.classList.remove('hidden');
      return;
    }

    els.btnSubmitMovie.disabled = true;
    els.btnSubmitMovie.textContent = 'Agregando…';

    try {
      await createCustomMovie(
        { title, genres: [genre], year, duration, rating: 0, director: '', synopsis, poster },
        state.userName
      );
      els.addMovieForm.reset();
      els.addYear.value = String(new Date().getFullYear());
      els.addMovieSheet.classList.add('hidden');
      state.activeGenre = 'Todas';
      state.renderedDeckKey = '';
      setActiveTab('swipe');
      showToast(`"${title}" agregada al mazo`);
    } catch (err) {
      console.error('Add movie failed:', err);
      els.addMovieError.textContent = err.message || 'No se pudo agregar la película.';
      els.addMovieError.classList.remove('hidden');
    } finally {
      els.btnSubmitMovie.disabled = false;
      els.btnSubmitMovie.textContent = 'Agregar a la sala';
    }
  });

  // Profile sheet
  els.btnProfile.addEventListener('click', () => openProfileSheet(false));
  els.btnCloseProfile.addEventListener('click', () => els.profileSheet.classList.add('hidden'));
  els.profileSheet.addEventListener('click', (e) => {
    if (e.target === els.profileSheet) els.profileSheet.classList.add('hidden');
  });

  els.profileNameForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = els.profileNameInput.value.trim();
    const key = normalizeNameKey(raw);
    if (!raw || !key) {
      els.profileNameError.textContent = 'Escribe un nombre válido.';
      els.profileNameError.classList.remove('hidden');
      return;
    }
    els.profileNameError.classList.add('hidden');
    try {
      await saveUserProfile(raw);
      state.userName = raw;
      state.nameKey = key;
      localStorage.setItem(STORAGE_NAME_KEY, raw);
      const existingProfile = state.profiles.find((p) => p.uid === state.uid);
      if (existingProfile) {
        existingProfile.name = raw;
        existingProfile.nameKey = key;
        existingProfile.updatedAtMs = Date.now();
      } else if (state.uid) {
        state.profiles.push({ id: state.uid, uid: state.uid, name: raw, nameKey: key, updatedAtMs: Date.now() });
      }
      renderAll();
      showToast(`Nombre actualizado a ${raw}`);
    } catch (err) {
      console.error(err);
      els.profileNameError.textContent = 'No se pudo actualizar el nombre.';
      els.profileNameError.classList.remove('hidden');
    }
  });

  els.btnAskReset.addEventListener('click', () => {
    els.btnAskReset.classList.add('hidden');
    els.resetConfirmBox.classList.remove('hidden');
  });

  els.btnCancelReset.addEventListener('click', () => {
    els.resetConfirmBox.classList.add('hidden');
    els.btnAskReset.classList.remove('hidden');
  });

  els.btnConfirmReset.addEventListener('click', async () => {
    els.btnConfirmReset.disabled = true;
    try {
      await clearMyVotes();
      state.votes = state.votes.filter((v) => v.uid !== state.uid);
      state.undoStack = [];
      state.optimisticVotes.clear();
      state.knownMatchIds.clear();
      state.renderedDeckKey = '';
      els.resetConfirmBox.classList.add('hidden');
      els.btnAskReset.classList.remove('hidden');
      els.profileSheet.classList.add('hidden');
      setActiveTab('swipe');
      showToast('Tus votos se reiniciaron');
      renderAll();
    } catch (err) {
      console.error('Reset failed:', err);
      showToast('Error al reiniciar tus votos.');
    } finally {
      els.btnConfirmReset.disabled = false;
    }
  });
}

async function loadCatalog() {
  const res = await fetch('./data/movies.json');
  if (!res.ok) throw new Error('No se pudo cargar el catálogo de películas.');
  const raw = await res.json();
  state.baseMovies = seededShuffle(raw, ROOM_DECK_SEED);
  state.catalogLoaded = true;
}

async function init() {
  els.addYear.value = String(new Date().getFullYear());
  bindEvents();

  if (state.userName) {
    enterAppUI();
  }

  try {
    await loadCatalog();
    renderAll();
  } catch (err) {
    console.error(err);
    showToast('Error al cargar el catálogo.');
  }

  try {
    const user = await ensureAuth();
    state.uid = user.uid;
    state.authReady = true;
    state.syncOnline = true;

    els.onboardingSyncNote.classList.add('is-online');
    els.onboardingSyncNote.innerHTML = '<i class="ph ph-cloud-check" aria-hidden="true"></i><span>Sala sincronizada en tiempo real</span>';

    if (state.userName) {
      saveUserProfile(state.userName).catch((err) => console.error('Profile refresh failed:', err));
    }

    startRoomSubscription();
  } catch (err) {
    console.error('Firebase init failed:', err);
    state.syncOnline = false;
    els.onboardingSyncNote.classList.add('is-error');
    els.onboardingSyncNote.innerHTML = '<i class="ph ph-warning-circle" aria-hidden="true"></i><span>No se pudo conectar a la sala. Recarga la página.</span>';
  }
}

init();
