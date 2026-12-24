import * as repo from './repo.js';
import {
  newRestaurant, notePreview, isFoodPlace, placeSymbol, placeGroup, PLACE_GROUPS, PLACE_TYPES, foursquareURL, sortVisits, lastVisit, displayRating, coverImage, matches, placeLine, directionLinks, today, now, findInJournal, eachPlaceOnce, nameKey, distance, parseLatLon,
} from './model.js';
import { renderMarkdown } from './md.js';
import { searchPlaces, locate, nearbyPlaces, placesAround, formatDistance, fallbackSearch, addressAt, locationOf } from './places.js';
import { createMap } from './map.js';
import * as offline from './offline.js';
import { FIELDS, suggest, applySuggestion } from './search.js';
import { findDuplicates, pairKey } from './duplicates.js';
import { fileDate } from './images.js';
import * as store from './store.js';
import { createSync } from './sync.js';

const APP_NAME = 'Bite-Stamped';
const main = document.getElementById('main');
const sheet = document.getElementById('sheet');

// --- helpers ---

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const OSM_COPYRIGHT = 'https://www.openstreetmap.org/copyright';
// "Powered by Foursquare", as Foursquare's brand guidelines ask, light or dark.
// Both logos; app.css shows the one for the theme in use.
const POWERED_BY_FOURSQUARE = `<a class="fsq-credit" href="https://foursquare.com" target="_blank" rel="noopener">
  <img class="on-light" src="icons/powered-by-foursquare.svg" alt="Powered by Foursquare" width="161" height="28">
  <img class="on-dark" src="icons/powered-by-foursquare-dark.svg" alt="Powered by Foursquare" width="161" height="28"></a>`;
const link = (path) => `#/r/${encodeURIComponent(path)}`;
// What kind of place, in a few words for cards: the cuisine (or category), else the type.
const kindLine = (r) => r.cuisine || r.type;

function formatDate(ymd, style = 'medium') {
  if (!ymd) return '';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Intl.DateTimeFormat(undefined, { dateStyle: style }).format(new Date(y, m - 1, d));
}

// "2026-10-12T19:30" → date and time; a date without a time → just the date.
function formatDateTime(value, style = 'medium') {
  const [, h, min] = String(value || '').match(/T(\d\d):(\d\d)/) || [];
  if (!h) return formatDate(value, style);
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(2000, 0, 1, Number(h), Number(min)));
  return `${formatDate(value, style)}, ${time}`;
}

// Read-only stars are one image to screen readers ("4 of 5 stars"). Star
// inputs are a radio group: one tab stop, arrow keys change the rating.
function stars(n, { input = false, name = 'rating', size = '' } = {}) {
  const items = [1, 2, 3, 4, 5].map((i) => input
    ? `<button type="button" class="star${i <= n ? ' on' : ''}" data-value="${i}" role="radio" aria-checked="${i === n}"
        tabindex="${i === (n || 1) ? 0 : -1}" aria-label="${i} star${i > 1 ? 's' : ''}">★</button>`
    : `<span class="star${i <= n ? ' on' : ''}">★</span>`).join('');
  return input
    ? `<span class="stars input ${size}" data-name="${name}" data-value="${n}" role="radiogroup" aria-label="Rating">${items}</span>`
    : n ? `<span class="stars ${size}" role="img" aria-label="${n} of 5 stars">${items}</span>` : '';
}

function setStars(group, value) {
  group.dataset.value = value;
  for (const s of $$('.star', group)) {
    const v = Number(s.dataset.value);
    s.classList.toggle('on', v <= value);
    s.setAttribute('aria-checked', String(v === value));
    s.tabIndex = v === (value || 1) ? 0 : -1;
  }
  group.dispatchEvent(new CustomEvent('rate', { bubbles: true, detail: value }));
}

// Star inputs: tapping the current value clears it.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.stars.input .star');
  if (!btn) return;
  const group = btn.parentElement;
  const v = Number(btn.dataset.value);
  setStars(group, Number(group.dataset.value) === v ? 0 : v);
});

const STAR_KEYS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, Home: -5, End: 5 };
document.addEventListener('keydown', (e) => {
  const btn = e.target.closest?.('.stars.input .star');
  if (!btn || !(e.key in STAR_KEYS)) return;
  e.preventDefault();
  const group = btn.parentElement;
  const next = Math.min(5, Math.max(1, (Number(group.dataset.value) || 0) + STAR_KEYS[e.key]));
  setStars(group, next);
  $(`.star[data-value="${next}"]`, group).focus();
});

const starValue = (root, name = 'rating') => Number($(`.stars.input[data-name="${name}"]`, root)?.dataset.value || 0);

async function hydrateImages(root = main) {
  await Promise.all($$('img[data-file]:not([src])', root).map(async (img) => {
    const url = await repo.imageURL(img.dataset.file);
    if (url) img.src = url;
    else img.closest('.thumb, .cover')?.classList.add('missing');
  }));
}

function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}

function openSheet(html, onReady) {
  sheet.innerHTML = html;
  sheet.showModal();
  onReady?.(sheet);
  hydrateImages(sheet);
}

// The × in a search box (.search-field): empties it and sends an 'input'
// event, so the screen reacts as if the text had been deleted. It only shows
// while there is text (app.css). The keyboard stays up if it was up.
let clearKeepsFocus = false;
document.addEventListener('pointerdown', (e) => {
  const field = e.target.closest?.('.search-clear')?.parentElement;
  clearKeepsFocus = !!field && document.activeElement === field.querySelector('input');
});
document.addEventListener('click', (e) => {
  const button = e.target.closest?.('.search-clear');
  if (!button) return;
  const input = button.parentElement.querySelector('input');
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (clearKeepsFocus) input.focus();
  clearKeepsFocus = false;
});

function closeSheet() {
  sheet.close();
  sheet.innerHTML = '';
}

// A sheet with data-sticky (on the sheet) closes only through its own
// buttons, not by tapping outside it or Escape.
sheet.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]') || (e.target === sheet && !sheet.dataset.sticky)) closeSheet();
});
sheet.addEventListener('cancel', (e) => { if (sheet.dataset.sticky) e.preventDefault(); });
sheet.addEventListener('close', () => { delete sheet.dataset.sticky; });

function pickFiles({ multiple = false, capture = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = multiple;
    if (capture) input.capture = 'environment';
    input.hidden = true;
    document.body.append(input); // some mobile browsers ignore detached file inputs
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    input.click();
  });
}

function setTitle(text) {
  document.title = text ? `${text} – ${APP_NAME}` : APP_NAME;
}

// --- list ---
// Three top-level lists, each as a list or a map: "Timeline" (#/, every visit,
// newest first, under a heading per day), "Visited" (#/visited) and "To Try"
// (#/totry), the last two with their own sort order (remembered on this device).

const LISTS = {
  timeline: { title: 'Timeline', hash: '#/' },
  visited: { title: 'Visited', hash: '#/visited' },
  totry: { title: 'To Try', hash: '#/totry' },
};
const SORTS = {
  visited: [['name', 'Name'], ['recent', 'Last visit'], ['rating', 'Rating'], ['visits', 'Most visits'], ['nearest', 'Nearest'], ['added', 'Date added']],
  totry: [['nearest', 'Nearest'], ['added', 'Date added'], ['name', 'Name']],
};
// view: Visited and To Try as a list or on the map; timelineView: the
// Timeline as a list or as a month calendar.
const listState = { view: 'list', timelineView: 'list', query: '', sorts: { visited: 'name', totry: 'nearest' } };
try {
  const saved = JSON.parse(localStorage.getItem('listState') || '{}');
  if (saved.view === 'map') listState.view = 'map';
  if (saved.timelineView === 'calendar') listState.timelineView = 'calendar';
  // Before v2, To Try's old default (date added) was saved even if never chosen;
  // before v3 the visited list was the start screen, sorted by last visit.
  if ((saved.v || 0) < 2 && saved.sorts?.totry === 'added') delete saved.sorts.totry;
  if ((saved.v || 0) < 3) delete saved.sorts?.visited;
  Object.assign(listState.sorts, saved.sorts);
} catch {}
// The order of a calendar day's visits: 'oldest' first (the default) or
// 'newest' first. On this device only, like the lists' sort order.
const DAY_ORDERS = [['oldest', 'Oldest first'], ['newest', 'Newest first']];
const dayOrder = {
  get() { try { return localStorage.getItem('calendarDayOrder') === 'newest' ? 'newest' : 'oldest'; } catch { return 'oldest'; } },
  set(order) {
    try {
      if (order === 'newest') localStorage.setItem('calendarDayOrder', 'newest');
      else localStorage.removeItem('calendarDayOrder');
    } catch {}
  },
};
// The search screens' steps (check in, new place): one compact line at the
// bottom saying which are done, running, still to come, skipped or failed.
// Shown unless turned off in Settings, on this device only.
const showSearchSteps = {
  get() { try { return localStorage.getItem('searchSteps') !== 'off'; } catch { return true; } },
  set(on) {
    try {
      if (on) localStorage.removeItem('searchSteps');
      else localStorage.setItem('searchSteps', 'off');
    } catch {}
  },
};
const STEP_WORDS = { pending: 'to come', active: 'running', done: 'done', skipped: 'skipped', failed: 'failed' };
// `steps`: [[id, label, what it does]]. Returns { set(id, state, note) }.
function stepLine(el, steps) {
  if (!el || !showSearchSteps.get()) { if (el) el.hidden = true; return { set() {}, get() {} }; }
  const state = new Map(steps.map(([id]) => [id, ['pending', '']]));
  const draw = () => {
    el.innerHTML = steps.map(([id, label, title]) => {
      const [s, note] = state.get(id);
      return `<li data-state="${s}" title="${esc(title)}"><span class="visually-hidden">${STEP_WORDS[s]}: </span>${esc(label)}${
        note === '' ? '' : ` <span class="step-note">${esc(String(note))}</span>`}</li>`;
    }).join('');
  };
  draw();
  return {
    set(id, s, note = '') {
      const [was, wasNote] = state.get(id);
      if (was === s && wasNote === note) return;
      state.set(id, [s, note]);
      if (el.isConnected) draw();
    },
    get: (id) => state.get(id)[0],
  };
}
const rememberList = () => {
  try { localStorage.setItem('listState', JSON.stringify({ v: 3, view: listState.view, timelineView: listState.timelineView, sorts: listState.sorts })); } catch {}
};
// "Back" from a restaurant goes to the list it was opened from.
let lastList = '';
const homeOf = (r) => (r?.toTry ? '#/totry' : lastList && lastList !== '#/totry' ? lastList : '#/');

let here = null; // device position, once "Nearest" asked for it
// Where each list's map was panned and zoomed to ({ lat, lon, zoom }), so it
// is there again on coming back (from a place, another tab); forgotten when
// the list is shown as a list.
const mapViews = {};
// A place's visits: the most recent few, the rest behind "Show all", so
// dishes and photos are close. The place whose visits are all shown stays
// so while you edit one of them and come back.
const RECENT_VISITS = 3;
let allVisitsOf = '';

// The month the Timeline's calendar shows (YYYY-MM; '' = this month), and
// the day picked in it (YYYY-MM-DD; '' = today, or the month's first visit).
let calendarMonth = '';
let calendarDay = '';

function sortRestaurants(list, sort) {
  const away = (r) => (here && r.lat !== null && r.lon !== null ? distance(here, r) : Infinity);
  const by = {
    recent: (a, b) => (lastVisit(b) || b.created).localeCompare(lastVisit(a) || a.created),
    rating: (a, b) => displayRating(b) - displayRating(a) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name),
    visits: (a, b) => b.visits.length - a.visits.length || a.name.localeCompare(b.name),
    added: (a, b) => (b.created || '').localeCompare(a.created || ''),
    nearest: (a, b) => away(a) - away(b) || a.name.localeCompare(b.name),
  }[sort] || (() => 0);
  return list.sort(by);
}

const ICONS = {
  sort: '<svg viewBox="0 0 24 24"><path d="M8 4v16M8 4 4.5 7.5M8 4l3.5 3.5M16 20V4M16 20l-3.5-3.5M16 20l3.5-3.5"/></svg>',
  map: '<svg viewBox="0 0 24 24"><path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6 9 4Zm0 0v14m6-12v14"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>',
  calendar: '<svg viewBox="0 0 24 24"><path d="M4.5 6.5h15v13h-15zM4.5 10.5h15M8.5 4v4M15.5 4v4"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  add: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  directions: '<svg viewBox="0 0 24 24"><path d="M3.5 11 20.5 3.5 13 20.5l-2-7.5-7.5-2Z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  clear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 7.6A5.5 5.5 0 0 1 17 10a4 4 0 0 1 2.4 6.8M16 18H7a4 4 0 0 1-1.3-7.8M3.5 3.5l17 17"/></svg>',
};

// Directions and sharing for one restaurant: map apps, the system share sheet,
// or the address to paste somewhere.
const ua = navigator.userAgent;
const isAppleDevice = /iPhone|iPad|iPod|Macintosh/.test(ua);
const isAndroid = /Android/.test(ua);

function openDirections(r) {
  const d = directionLinks(r);
  if (!d) return;
  const app = (href, label) => `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  const shareText = [r.name, d.address].filter(Boolean).join('\n');
  openSheet(`
    <div class="choice">
      <h2>${esc(r.name)}</h2>
      ${d.address ? `<p class="muted small">${esc(d.address)}</p>` : ''}
      ${isAppleDevice || !isAndroid ? app(d.apple, 'Apple Maps') : ''}
      ${app(d.google, 'Google Maps')}
      ${app(d.waze, 'Waze')}
      ${isAndroid ? `<a class="btn" href="${esc(d.geo)}">Other map app</a>` : ''}
      ${navigator.share ? '<button type="button" class="btn" id="shareBtn">Share…</button>' : ''}
      <button type="button" class="btn" id="copyBtn">Copy address</button>
      <button type="button" class="btn" data-close>Cancel</button>
    </div>`, (dlg) => {
    $('#shareBtn', dlg)?.addEventListener('click', async () => {
      try {
        await navigator.share({ title: r.name, text: shareText, url: d.web });
        closeSheet();
      } catch {
        // cancelled: leave the sheet open
      }
    });
    $('#copyBtn', dlg).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(`${shareText}\n${d.web}`);
        closeSheet();
        toast('Address copied');
      } catch {
        toast('Could not copy');
      }
    });
    for (const a of $$('a.btn', dlg)) a.addEventListener('click', () => setTimeout(closeSheet));
  });
}

// "Mon, Nov 2" (with the year when it isn't this year).
function formatDay(ymd) {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const sameYear = y === new Date().getFullYear();
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
    .format(new Date(y, m - 1, d));
}
function formatTime(value) {
  const [, h, min] = String(value || '').match(/T(\d\d):(\d\d)/) || [];
  return h ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(2000, 0, 1, Number(h), Number(min))) : '';
}

function renderList(tab) {
  const { title } = LISTS[tab];
  lastList = LISTS[tab].hash;
  setTitle(tab === 'timeline' ? '' : title);
  const everything = repo.all();
  const sort = () => listState.sorts[tab];

  main.innerHTML = `
    <header class="bar">
      <button type="button" class="icon-btn" id="sortBtn" aria-label="Sort">${ICONS.sort}</button>
      <h1 class="center">${title}</h1>
      <button type="button" class="icon-btn" id="viewBtn"></button>
      ${tab === 'timeline'
        ? `<a class="icon-btn" href="#/checkin" aria-label="Check in">${ICONS.add}</a>`
        : `<a class="icon-btn" href="#/new${tab === 'totry' ? '?totry=1' : ''}" aria-label="Add place">${ICONS.add}</a>`}
    </header>
    <div class="list-tools">
      <span class="search-field"><input type="search" id="q" placeholder="Search places, dishes, people…" value="${esc(listState.query)}" autocomplete="off" aria-describedby="qSuggest"><button type="button" class="search-clear" aria-label="Clear search">${ICONS.clear}</button></span>
      <div class="search-suggest" id="qSuggest" aria-live="polite" hidden></div>
      ${tab === 'timeline' ? '<button type="button" class="btn offline-btn" id="offlineBtn" hidden></button>' : ''}
      <p class="muted small sort-note" id="sortNote"></p>
    </div>
    <ul class="cards" id="cards"></ul>
    <section class="calendar" id="calView" hidden></section>
    <div class="map-view" id="mapView" hidden><div class="map-box" id="mapBox"></div><div class="map-card" id="mapCard" hidden></div></div>`;

  let map = null;
  const shownRestaurants = () => sortRestaurants(
    everything.filter((r) => (tab === 'timeline' ? r.visits.length > 0 : (tab === 'totry') === r.toTry) && matches(r, listState.query)),
    sort(),
  );
  // The cover photo, or else a symbol for the kind of place (also shown
  // when the photo can't be loaded).
  const thumb = (r) => {
    const cover = coverImage(r);
    return `<span class="thumb place-thumb"><span class="symbol" aria-hidden="true">${placeSymbol(r)}</span>${
      cover ? `<img data-file="${esc(cover)}" alt="">` : ''}</span>`;
  };

  // One timeline entry: a visit, with its restaurant.
  const visitCard = (r, v) => {
    const sub = [kindLine(r), placeLine(r)].filter(Boolean).join(' · ');
    const when = [formatTime(v.date), v.people.length ? `with ${v.people.join(', ')}` : ''].filter(Boolean).join(' · ');
    return `<a class="card" href="${link(r.path)}">
      ${thumb(r)}
      <span class="card-body">
        <strong>${esc(r.name)}</strong>
        ${v.rating ? stars(v.rating, { size: 'small' }) : ''}
        ${sub ? `<small>${esc(sub)}</small>` : ''}
        ${when ? `<small class="muted">${esc(when)}</small>` : ''}
      </span></a>`;
  };

  const card = (r) => {
    const last = lastVisit(r);
    const away = sort() === 'nearest' && here && r.lat !== null ? formatDistance(distance(here, r)) : '';
    const sub = [away, kindLine(r), placeLine(r)].filter(Boolean).join(' · ');
    const when = tab === 'totry'
      ? (r.created ? `Added ${formatDate(r.created)}` : '')
      : r.visits.length ? `${r.visits.length} visit${r.visits.length > 1 ? 's' : ''} · ${formatDate(last)}` : '';
    // The notes' first line, so places with notes stand out.
    const note = notePreview(r.notes);
    return `<a class="card" href="${link(r.path)}">
      ${thumb(r)}
      <span class="card-body">
        <strong>${esc(r.name)}</strong>
        ${stars(displayRating(r), { size: 'small' })}
        ${sub ? `<small>${esc(sub)}</small>` : ''}
        ${when ? `<small class="muted">${esc(when)}</small>` : ''}
        ${note ? `<small class="note-line"><span aria-hidden="true">📝 </span>${esc(note)}</small>` : ''}
      </span></a>`;
  };

  // Long lists are drawn a part at a time: the first cards at once, more as
  // the end comes near while scrolling (a journal can have thousands of
  // visits, and drawing them all made the screen slow to appear).
  const CHUNK = 50;
  let more = null; // IntersectionObserver of the current list
  // `untilDay` (YYYY-MM-DD, the timeline): draw at least down to that day.
  const fillList = ({ untilDay = '' } = {}) => {
    more?.disconnect();
    more = null;
    const shown = shownRestaurants();
    const cards = $('#cards');
    if (!shown.length) {
      cards.innerHTML = `<li class="empty">${
        listState.query ? 'Nothing matches your search.'
        : tab === 'totry' ? 'Places you want to try go here.<br><a href="#/new?totry=1">Add one</a>'
        : everything.length ? (tab === 'timeline' ? 'No visits yet.' : 'No visited places yet.')
        : 'Your journal is empty.<br><a href="#/new">Add your first place</a>'
      }</li>`;
      return;
    }
    cards.classList.toggle('timeline', tab === 'timeline');
    // The timeline: every visit, newest first, under a heading per day.
    const items = tab === 'timeline'
      ? shown.flatMap((r) => r.visits.filter((v) => v.date).map((v) => ({ r, v }))).sort((a, b) => b.v.date.localeCompare(a.v.date))
      : shown;
    cards.innerHTML = '<li class="more" aria-hidden="true"></li>';
    const end = cards.lastElementChild;
    let drawn = 0;
    let lastDay = '';
    const drawMore = (count = CHUNK) => {
      const upTo = Math.min(items.length, drawn + count);
      if (tab === 'timeline') {
        let sameDay = ''; // cards that go on under the last heading drawn
        let html = '';
        for (let i = drawn; i < upTo; i++) {
          const { r, v } = items[i];
          const day = v.date.slice(0, 10);
          const li = `<li>${visitCard(r, v)}</li>`;
          if (day === lastDay && !html) { sameDay += li; continue; }
          if (day !== lastDay) {
            if (html) html += '</ul></li>';
            html += `<li class="day" data-day="${esc(day)}"><h2 class="day-heading">${esc(formatDay(day))}</h2><ul class="cards">`;
            lastDay = day;
          }
          html += li;
        }
        if (sameDay) end.previousElementSibling?.querySelector('ul').insertAdjacentHTML('beforeend', sameDay);
        if (html) end.insertAdjacentHTML('beforebegin', `${html}</ul></li>`);
      } else {
        end.insertAdjacentHTML('beforebegin', items.slice(drawn, upTo).map((r) => `<li>${card(r)}</li>`).join(''));
      }
      drawn = upTo;
      listState.drawn = drawn;
      hydrateImages(cards);
      if (drawn >= items.length) { end.hidden = true; more?.disconnect(); }
    };
    // After a sync, as many as before, so the scroll position is still there.
    drawMore(keepDrawn ? Math.max(CHUNK, listState.drawn || 0) : CHUNK);
    if (untilDay) {
      // Newest first: draw until a day before the one wanted has come, so all of it is there.
      while (drawn < items.length && items[drawn - 1].v.date.slice(0, 10) >= untilDay) drawMore();
      // And some after it, so that day can scroll to the top.
      if (drawn < items.length) drawMore();
    }
    if (drawn < items.length) {
      more = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) drawMore(); }, { rootMargin: '1500px 0px' });
      more.observe(end);
    }
  };

  const fillMap = () => {
    map?.destroy();
    $('#mapCard').hidden = true;
    const shown = shownRestaurants();
    const byPath = new Map(shown.map((r) => [r.path, r]));
    // Start close around you, or until your location is known, around the
    // place visited (or added) most recently, rather than the whole world.
    const latest = shown
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon))
      .reduce((best, r) => (!best || (lastVisit(r) || r.created || '') > (lastVisit(best) || best.created || '') ? r : best), null);
    const thisMap = map = createMap($('#mapBox'), {
      pins: shown.map((r) => ({ id: r.path, lat: r.lat, lon: r.lon, label: r.name })),
      here,
      focus: here || latest,
      view: mapViews[tab],
      onMove: (view) => { mapViews[tab] = view; },
      onPin: (path) => {
        const box = $('#mapCard');
        if (!path) { box.hidden = true; return; }
        box.innerHTML = card(byPath.get(path));
        box.hidden = false;
        hydrateImages(box);
      },
    });
    const missing = shown.filter((r) => r.lat === null || r.lon === null);
    const findable = missing.filter((r) => r.address);
    const note = $('#sortNote');
    note.textContent = missing.length ? `${missing.length} without a location ${missing.length === 1 ? 'is' : 'are'} not on the map.` : '';
    if (findable.length && navigator.onLine) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'text-btn';
      b.textContent = findable.length === missing.length
        ? `Find ${findable.length === 1 ? 'it' : 'them'} from the address`
        : `Find the ${findable.length === 1 ? 'one' : findable.length} with an address`;
      note.append(' ', b);
      b.addEventListener('click', () => findLocations(findable, note));
    }
    if (!here) {
      locate().then((pos) => {
        if (!pos) return;
        here = pos;
        if (map === thisMap) thisMap.setHere(pos);
      });
    }
  };

  // Looks up where places with an address are (one a second, as
  // OpenStreetMap asks), saves each one found, then draws the map again.
  const findLocations = async (places, note) => {
    let found = 0;
    let streetOnly = 0;
    for (const [i, r] of places.entries()) {
      note.textContent = `Finding ${i + 1} of ${places.length}: ${r.name}…`;
      try {
        const at = await locationOf(r);
        if (at) {
          await repo.save({ ...r, lat: Math.round(at.lat * 1e6) / 1e6, lon: Math.round(at.lon * 1e6) / 1e6 });
          found++;
          if (!at.exact) streetOnly++;
        }
      } catch {}
      if (!$('#mapBox')) return; // left the screen
    }
    toast([
      found === places.length ? `Found ${found === 1 ? 'it' : `all ${found}`}.` : `Found ${found} of ${places.length}; OpenStreetMap doesn’t know the other addresses.`,
      streetOnly ? `For ${streetOnly === 1 ? 'one' : streetOnly} only the street was found, so ${streetOnly === 1 ? 'its pin is' : 'their pins are'} somewhere along it: edit to set the location.` : '',
    ].filter(Boolean).join(' '));
    render(); // the list screen again, with them on the map
  };

  const fill = () => {
    const timeline = tab === 'timeline';
    const mapMode = !timeline && listState.view === 'map';
    const calMode = timeline && listState.timelineView === 'calendar';
    $('#cards').hidden = mapMode || calMode;
    $('#mapView').hidden = !mapMode;
    $('#calView').hidden = !calMode;
    // The calendar has no search: it shows every visit.
    $('.search-field').hidden = calMode;
    if (calMode) $('#qSuggest').hidden = true;
    const [icon, label] = timeline
      ? (calMode ? [ICONS.list, 'Show as list'] : [ICONS.calendar, 'Show as calendar'])
      : (mapMode ? [ICONS.list, 'Show as list'] : [ICONS.map, 'Show on map']);
    $('#viewBtn').innerHTML = icon;
    $('#viewBtn').setAttribute('aria-label', label);
    // The timeline has one order (newest first); keep the button's space so the title stays centered.
    $('#sortBtn').hidden = mapMode;
    $('#sortBtn').style.visibility = timeline ? 'hidden' : '';
    $('#sortNote').textContent = '';
    if (mapMode) fillMap();
    else { map?.destroy(); map = null; if (calMode) fillCalendar(); else fillList(); }
  };

  // The timeline as a month calendar, as in Apple's Calendar: each day with
  // a dot per visit (all of them: it has no search) in the color of the kind of
  // place, today in red. The day picked has its visits listed below the
  // month. Months by the arrows, by swiping, or Today.
  let calVisits = new Map(); // YYYY-MM-DD → [{ r, v }], earliest first
  const fillCalendar = () => {
    const cal = $('#calView');
    calVisits = new Map();
    for (const r of everything) {
      if (!r.visits.length) continue;
      for (const v of r.visits) {
        if (!v.date) continue;
        const day = v.date.slice(0, 10);
        if (!calVisits.has(day)) calVisits.set(day, []);
        calVisits.get(day).push({ r, v });
      }
    }
    for (const list of calVisits.values()) list.sort((a, b) => a.v.date.localeCompare(b.v.date));
    const pad = (n) => String(n).padStart(2, '0');
    const todayKey = today();
    if (!calendarMonth) calendarMonth = todayKey.slice(0, 7);
    const [y, m] = calendarMonth.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const days = new Date(y, m, 0).getDate();
    const keys = [...Array(days)].map((_, i) => `${calendarMonth}-${pad(i + 1)}`);
    // The day picked: kept while in this month; else today, or the first day with visits.
    if (!calendarDay.startsWith(calendarMonth)) {
      calendarDay = todayKey.startsWith(calendarMonth) ? todayKey : keys.find((k) => calVisits.has(k)) || keys[0];
    }
    // The week starts where the device's language says (Sunday in the US).
    let weekStart = 0;
    try { weekStart = (new Intl.Locale(navigator.language).getWeekInfo?.() || new Intl.Locale(navigator.language).weekInfo)?.firstDay % 7 || 0; } catch {}
    const lead = (first.getDay() - weekStart + 7) % 7;
    const dayNames = [...Array(7)].map((_, i) => new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(new Date(2024, 0, 7 + weekStart + i)));
    let inMonth = 0;
    const groups = new Set();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span class="cal-day blank"></span>';
    keys.forEach((key, i) => {
      const list = calVisits.get(key) || [];
      inMonth += list.length;
      const kinds = list.map(({ r }) => placeGroup(r));
      for (const k of kinds) groups.add(k);
      const dots = list.length ? `<span class="cal-dots" aria-hidden="true">${kinds.slice(0, 4).map((k) => `<i data-group="${k}"></i>`).join('')}</span>` : '';
      const label = `${formatDay(key)}${list.length ? `, ${list.length} visit${list.length > 1 ? 's' : ''}` : ''}`;
      cells += `<button type="button" class="cal-day${list.length ? ' has-visits' : ''}${key === todayKey ? ' today' : ''}" data-day="${key}" aria-label="${esc(label)}" aria-pressed="${key === calendarDay}"><span class="cal-num">${i + 1}</span>${dots}</button>`;
    });
    const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(first);
    // The colors of the kinds of places this month.
    const legend = PLACE_GROUPS.filter(([k]) => groups.has(k))
      .map(([k, name]) => `<span><i data-group="${k}" aria-hidden="true"></i>${esc(name)}</span>`).join('');
    cal.innerHTML = `
      <div class="cal-month">
        <div class="cal-head">
          <button type="button" class="icon-btn" data-month="-1" aria-label="Previous month">${ICONS.prev}</button>
          <h2 class="cal-title">${esc(monthName)}</h2>
          <button type="button" class="icon-btn" data-month="1" aria-label="Next month">${ICONS.next}</button>
        </div>
        <div class="cal-grid cal-names" aria-hidden="true">${dayNames.map((n) => `<span>${esc(n)}</span>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
        <p class="muted small cal-foot">${inMonth ? `${inMonth} visit${inMonth > 1 ? 's' : ''} this month` : 'No visits this month'}${
          calendarMonth === todayKey.slice(0, 7) ? '' : ' · <button type="button" class="text-btn" data-month="today">Today</button>'}</p>
        ${legend ? `<p class="cal-legend small">${legend}</p>` : ''}
      </div>
      <section class="cal-agenda" id="calAgenda" aria-live="polite"></section>`;
    fillAgenda();
  };
  // The visits on the day picked, under the month.
  const fillAgenda = () => {
    const list = [...(calVisits.get(calendarDay) || [])];
    if (dayOrder.get() === 'newest') list.reverse();
    const box = $('#calAgenda');
    box.innerHTML = `<h2 class="day-heading">${esc(formatDay(calendarDay))}</h2>${
      list.length
        ? `<ul class="cards">${list.map(({ r, v }) => `<li>${visitCard(r, v)}</li>`).join('')}</ul>
           <button type="button" class="text-btn" data-timeline="${calendarDay}">Show in the timeline</button>`
        : '<p class="muted">No visits.</p>'}`;
    hydrateImages(box);
  };
  const pickDay = (day) => {
    calendarDay = day;
    for (const b of $$('#calView .cal-day[data-day]')) b.setAttribute('aria-pressed', String(b.dataset.day === day));
    fillAgenda();
  };
  const moveMonth = (step) => {
    if (step === 'today') { calendarMonth = today().slice(0, 7); calendarDay = today(); }
    else {
      const [y, m] = calendarMonth.split('-').map(Number);
      const d = new Date(y, m - 1 + step, 1);
      calendarMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }
    fillCalendar();
  };
  $('#calView').addEventListener('click', (e) => {
    const month = e.target.closest('[data-month]');
    if (month) { moveMonth(month.dataset.month === 'today' ? 'today' : Number(month.dataset.month)); return; }
    const day = e.target.closest('.cal-day[data-day]');
    if (day) { if (!swiped) pickDay(day.dataset.day); return; }
    const jump = e.target.closest('[data-timeline]');
    if (!jump) return;
    // The timeline from that day.
    listState.timelineView = 'list';
    rememberList();
    fill();
    fillList({ untilDay: jump.dataset.timeline });
    $(`#cards li.day[data-day="${jump.dataset.timeline}"]`)?.scrollIntoView({ block: 'start' });
  });
  // Swiping left or right changes the month.
  let swipe = null;
  let swiped = false; // the click at the end of a swipe isn't a tap on a day
  $('#calView').addEventListener('pointerdown', (e) => { swipe = e.target.closest('.cal-month') ? { x: e.clientX, y: e.clientY } : null; swiped = false; });
  $('#calView').addEventListener('pointerup', (e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { swiped = true; moveMonth(dx < 0 ? 1 : -1); }
  });

  const useNearest = async () => {
    $('#sortNote').textContent = 'Finding your location…';
    const pos = await locate();
    if (pos) here = pos;
    $('#sortNote').textContent = pos ? '' : 'Your location is not available, so “Nearest” cannot sort.';
    if (pos && sort() === 'nearest' && listState.view === 'list' && tab !== 'timeline') fillList();
  };

  // Suggestions under the search box (search.js): while typing tag:, with:,
  // city:… the values of that field among this tab's places; with the box
  // empty, or part of a field's name typed, the fields themselves.
  const q = $('#q');
  const suggestBox = $('#qSuggest');
  const tabPlaces = everything.filter((r) => (tab === 'timeline' ? r.visits.length > 0 : (tab === 'totry') === r.toTry));
  let offered = null; // what Return picks: the first suggestion
  const setQuery = (text) => {
    q.value = text;
    listState.query = text;
    fill();
    drawSuggestions();
  };
  const drawSuggestions = () => {
    offered = null;
    const text = q.value;
    if (document.activeElement !== q) { suggestBox.hidden = true; return; }
    const s = suggest(text, tabPlaces);
    if (s) {
      const name = FIELDS[s.field].label.toLowerCase();
      if (s.values.length) offered = () => setQuery(applySuggestion(text, s, s.values[0].value));
      suggestBox.innerHTML = s.values.length
        ? s.values.map((v, i) => `<button type="button" class="chip" data-i="${i}">${esc(v.value)} <small>${v.count}</small></button>`).join('')
        : `<p class="muted small">No ${esc(name)} here contains “${esc(text.slice(s.start).replace(/^[a-z]+:"?/i, ''))}”.</p>`;
      for (const b of $$('[data-i]', suggestBox)) b.addEventListener('click', () => setQuery(applySuggestion(text, s, s.values[Number(b.dataset.i)].value)));
      suggestBox.hidden = false;
      return;
    }
    // The fields: all of them in an empty box, or those starting with the
    // word being typed ("ta" → tag:).
    const word = /(^|\s)([a-z]{2,})$/i.exec(text)?.[2]?.toLowerCase();
    const fields = text.trim()
      ? Object.keys(FIELDS).filter((f) => word && f.startsWith(word) && f !== word)
      : ['tag', 'with', 'city', 'type', 'cuisine', 'dish']; // state: and name: work too, typed
    if (!fields.length) { suggestBox.hidden = true; return; }
    const start = text.trim() ? text.length - word.length : text.length;
    suggestBox.innerHTML = `${text.trim() ? '' : '<span class="muted small">Search only in</span>'}${
      fields.map((f) => `<button type="button" class="chip field" data-field="${f}">${f}:</button>`).join('')}`;
    for (const b of $$('[data-field]', suggestBox)) b.addEventListener('click', () => setQuery(`${text.slice(0, start)}${b.dataset.field}:`));
    if (text.trim()) offered = () => setQuery(`${text.slice(0, start)}${fields[0]}:`);
    suggestBox.hidden = false;
  };
  // Tapping a suggestion mustn't take the focus (and the keyboard) away.
  suggestBox.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  q.addEventListener('input', () => { listState.query = q.value; fill(); drawSuggestions(); });
  q.addEventListener('focus', drawSuggestions);
  q.addEventListener('blur', () => { suggestBox.hidden = true; });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && offered && !suggestBox.hidden) { e.preventDefault(); offered(); }
    if (e.key === 'Escape' && !suggestBox.hidden) { e.preventDefault(); suggestBox.hidden = true; }
  });
  $('#viewBtn').addEventListener('click', () => {
    if (tab === 'timeline') {
      listState.timelineView = listState.timelineView === 'calendar' ? 'list' : 'calendar';
      // The calendar opens on this month.
      if (listState.timelineView === 'calendar') calendarMonth = calendarDay = '';
    } else {
      listState.view = listState.view === 'map' ? 'list' : 'map';
      if (listState.view === 'list') for (const key of Object.keys(mapViews)) delete mapViews[key];
    }
    rememberList();
    fill();
  });
  $('#sortBtn').addEventListener('click', () => {
    openSheet(`
      <div class="choice sort-choice">
        <h2>Sort ${title}</h2>
        ${SORTS[tab].map(([value, label]) => `<button type="button" class="btn${value === sort() ? ' selected' : ''}" data-sort="${value}">${label}${value === sort() ? ' ✓' : ''}</button>`).join('')}
        <button type="button" class="btn" data-close>Cancel</button>
      </div>`, (dlg) => {
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-sort]');
        if (!b) return;
        listState.sorts[tab] = b.dataset.sort;
        rememberList();
        closeSheet();
        fill();
        if (sort() === 'nearest') useNearest();
      });
    });
  });

  fill();
  if (sort() === 'nearest' && !here) useNearest();
  if (tab === 'timeline') {
    showOfflineButton();
    $('#offlineBtn').addEventListener('click', openOfflineCheckIns);
  }
}

// --- offline check-ins ---
// Saved on the check-in screens when the place search can't be reached
// (offline.js). The Timeline shows a button for them while there are any.

async function showOfflineButton() {
  const btn = $('#offlineBtn');
  if (!btn) return;
  const items = await offline.list();
  if (!btn.isConnected) return;
  btn.hidden = !items.length;
  btn.innerHTML = `${ICONS.offline}<span>${items.length} offline check-in${items.length === 1 ? '' : 's'} to finish</span>`;
}

async function openOfflineCheckIns() {
  const items = (await offline.list()).slice().reverse(); // newest first
  if (!items.length) return showOfflineButton();
  openSheet(`
    <div class="choice offline-list">
      <h2>Offline check-ins</h2>
      <p class="muted small">Saved when the place search couldn’t be reached. Open one to search where you were then and check in at that time.</p>
      <ul class="place-list">${items.map((c) => `
        <li><a href="#/new?offline=${encodeURIComponent(c.id)}">
          <span class="place-text"><strong>${c.query ? `“${esc(c.query)}”` : 'No search text'}</strong><small>${esc(formatDateTime(c.date))}${
            c.lat === null ? ' · no location' : ''}</small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
        </a><button type="button" class="text-btn danger" data-del="${esc(c.id)}" aria-label="Delete this offline check-in">Delete</button></li>`).join('')}
      </ul>
      <button type="button" class="btn" data-close>Close</button>
    </div>`, (dlg) => {
    dlg.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]');
      if (!b || !confirm('Delete this offline check-in?')) return;
      await offline.remove(b.dataset.del);
      showOfflineButton();
      if ((await offline.list()).length) openOfflineCheckIns();
      else closeSheet();
    });
  });
}

// A point on a map (not directions to it): an offline check-in's location.
function pointLinks(lat, lon, label) {
  const ll = `${lat},${lon}`;
  return [
    ['Apple Maps', `https://maps.apple.com/?ll=${ll}&q=${encodeURIComponent(label)}`],
    ['Google Maps', `https://www.google.com/maps/search/?api=1&query=${ll}`],
  ];
}

// Keeps a check-in for later: what was typed, where the device is and when.
async function saveOfflineCheckIn(query, button) {
  const date = now(); // the time of the check-in, not of finding the location
  if (button) { button.disabled = true; button.textContent = 'Saving…'; }
  const here = await locate();
  await offline.add({ query, lat: here?.lat, lon: here?.lon, date });
  toast(here ? 'Saved for later, with your location' : 'Saved for later (your location was not available)');
  location.replace('#/');
}

// The button on the check-in screens, shown when the place search can't be reached.
const SAVE_OFFLINE = `<div class="save-offline" id="saveOffline" hidden>
  <button type="button" class="btn primary" id="saveOfflineBtn">Save offline check-in</button>
  <p class="muted small">Keeps what you typed, where you are and the time. Finish it from the Timeline when you are back online.</p>
</div>`;
function offerOfflineSave(show = true) {
  const box = $('#saveOffline');
  if (box) box.hidden = !show;
}

// --- detail ---

function renderDetail(path) {
  const r = repo.get(path);
  if (!r) return notFound();
  setTitle(r.name);
  const cover = r.photos[0]?.file;
  const directions = directionLinks(r);
  const contact = [
    directions ? `<button type="button" class="contact-btn" data-directions>📍 ${esc(r.address || 'Directions')}</button>` : '',
    r.website ? `<a href="${esc(/^https?:/.test(r.website) ? r.website : 'https://' + r.website)}" target="_blank" rel="noopener">🌐 ${esc(r.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>` : '',
    r.phone ? `<a href="tel:${esc(r.phone.replace(/[^\d+]/g, ''))}">📞 ${esc(r.phone)}</a>` : '',
    // Found on Foursquare: its terms ask for a link to the place there.
    r.foursquareId ? `<a href="${esc(foursquareURL(r.foursquareId))}" target="_blank" rel="noopener">🔗 View on Foursquare</a>` : '',
  ].filter(Boolean);
  // Folding away one visit saves nothing: fold from two on.
  const foldVisits = r.visits.length > RECENT_VISITS + 1;
  const showAllVisits = !foldVisits || allVisitsOf === r.path;

  main.innerHTML = `
    <header class="bar">
      <a class="icon-btn" href="${homeOf(r)}" aria-label="Back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>
      <span class="grow"></span>
      ${directions ? `<button type="button" class="icon-btn" data-directions aria-label="Directions and sharing">${ICONS.directions}</button>` : ''}
      <a class="text-btn" href="#/edit/${encodeURIComponent(r.path)}">Edit</a>
    </header>
    ${cover ? `<div class="cover"><img data-file="${esc(cover)}" alt=""></div>` : ''}
    <section class="detail-head">
      <h1>${esc(r.name)}</h1>
      ${[r.type, r.cuisine, placeLine(r)].filter(Boolean).length ? `<p class="muted">${esc([r.type, r.cuisine, placeLine(r)].filter(Boolean).join(' · '))}</p>` : ''}
      <div class="head-row">
        ${stars(r.rating, { input: true, size: 'large' })}
        <button type="button" class="chip${r.toTry ? ' on' : ''}" id="toTry">${r.toTry ? '★ To try' : '☆ To try'}</button>
      </div>
      ${!r.rating && displayRating(r) ? `<p class="muted small">Visits average ${displayRating(r)} ★</p>` : ''}
      ${contact.length ? `<div class="contact">${contact.join('')}</div>` : ''}
      ${r.foursquareId ? `<p class="fsq-place">${POWERED_BY_FOURSQUARE}</p>` : ''}
      ${r.tags.length ? `<div class="tags">${r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      ${r.notes ? `<div class="notes">${renderMarkdown(r.notes)}</div>` : ''}
    </section>

    <section class="block">
      <div class="block-head"><h2>Visits <span class="count">${r.visits.length || ''}</span></h2><button class="text-btn" id="addVisit">+ Visit</button></div>
      ${r.visits.length ? `<ul class="rows" id="visitRows">${sortVisits(r.visits).map((v, i) => `
        <li${i >= RECENT_VISITS && !showAllVisits ? ' hidden' : ''}><button class="row-btn" data-visit="${r.visits.indexOf(v)}">
          <span class="row-main"><strong>${esc(formatDateTime(v.date, 'long'))}</strong>${stars(v.rating, { size: 'small' })}</span>
          ${v.people.length ? `<small>with ${esc(v.people.join(', '))}</small>` : ''}
          ${v.notes ? `<small class="muted pre">${esc(v.notes)}</small>` : ''}
        </button></li>`).join('')}</ul>${foldVisits ? `
        <button type="button" class="text-btn more-visits" id="moreVisits" aria-controls="visitRows" aria-expanded="${showAllVisits}">${
          showAllVisits ? 'Show only the recent visits' : `Show all ${r.visits.length} visits`}</button>` : ''}` : '<p class="muted small">No visits yet.</p>'}
    </section>

    ${isFoodPlace(r) || r.dishes.length ? `<section class="block">
      <div class="block-head"><h2>Dishes <span class="count">${r.dishes.length || ''}</span></h2><button class="text-btn" id="addDish">+ Dish</button></div>
      ${r.dishes.length ? `<ul class="rows">${r.dishes.map((m, i) => `
        <li><button class="row-btn with-thumb" data-dish="${i}">
          <span class="thumb small">${m.image ? `<img data-file="${esc(m.image)}" alt="">` : '<span class="initial">🍽</span>'}</span>
          <span class="row-text">
            <span class="row-main"><strong>${esc(m.name)}</strong>${m.price ? `<span class="muted">${esc(m.price)}</span>` : ''}</span>
            ${stars(m.rating, { size: 'small' })}
            ${m.notes ? `<small class="muted pre">${esc(m.notes)}</small>` : ''}
          </span>
        </button></li>`).join('')}</ul>` : '<p class="muted small">No dishes yet.</p>'}
    </section>` : ''}

    <section class="block">
      <div class="block-head"><h2>Photos <span class="count">${r.photos.length || ''}</span></h2><button class="text-btn" id="addPhotos">+ Photos</button></div>
      ${r.photos.length ? `<ul class="grid">${r.photos.map((p, i) => `
        <li><button class="photo" data-photo="${i}">
          <span class="thumb square"><img data-file="${esc(p.file)}" alt="${esc(p.title)}"></span>
          ${p.title ? `<span class="caption">${esc(p.title)}</span>` : ''}
        </button></li>`).join('')}</ul>` : '<p class="muted small">No photos yet.</p>'}
    </section>

    <p class="danger-zone"><button class="text-btn danger" id="deleteRestaurant">Delete place</button></p>`;

  hydrateImages();

  $('.detail-head .stars.input').addEventListener('rate', async (e) => {
    r.rating = e.detail;
    await repo.save(r);
  });
  $('#toTry').addEventListener('click', async () => {
    r.toTry = !r.toTry;
    await repo.save(r);
    renderDetail(r.path);
  });
  $('#addVisit').addEventListener('click', () => editVisit(r, -1));
  for (const b of $$('[data-directions]', main)) b.addEventListener('click', () => openDirections(r));
  if (pendingVisit?.path === path) { const { index = -1, ...more } = pendingVisit; pendingVisit = null; editVisit(r, index, more); }
  $$('[data-visit]').forEach((b) => b.addEventListener('click', () => editVisit(r, Number(b.dataset.visit))));
  $('#moreVisits')?.addEventListener('click', (e) => {
    const all = allVisitsOf !== r.path;
    allVisitsOf = all ? r.path : '';
    $$('#visitRows > li').forEach((li, i) => { li.hidden = !all && i >= RECENT_VISITS; });
    e.currentTarget.textContent = all ? 'Show only the recent visits' : `Show all ${r.visits.length} visits`;
    e.currentTarget.setAttribute('aria-expanded', String(all));
    // Folded again from far down the list: back to the visits, not past them.
    if (!all) {
      const section = $('#visitRows').closest('.block');
      if (section.getBoundingClientRect().top < 0) section.scrollIntoView({ block: 'start' });
    }
  });
  $('#addDish')?.addEventListener('click', () => editDish(r, -1));
  $$('[data-dish]').forEach((b) => b.addEventListener('click', () => editDish(r, Number(b.dataset.dish))));
  $('#addPhotos').addEventListener('click', () => addPhotos(r));
  $$('[data-photo]').forEach((b) => b.addEventListener('click', () => editPhoto(r, Number(b.dataset.photo))));
  $('#deleteRestaurant').addEventListener('click', async () => {
    if (!confirm(`Delete “${r.name}” with all its visits, dishes and photos?`)) return;
    await repo.remove(r);
    toast('Deleted');
    location.hash = homeOf(r);
  });
}

// Suggestions under a field of the place form, from what the journal
// already has, narrowed as you type: the values that start with what's typed
// (or have a word that does) first, then those containing it, the most used
// first. `values()` gives [{ value, count }]. With `list` the field holds
// several values separated by commas (Cuisine), and the suggestions are for
// the one being typed, leaving out those already in the field.
const fold = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function suggestValues(input, values, { list = false, max = 8 } = {}) {
  const box = document.createElement('div');
  box.className = 'search-suggest field-suggest';
  box.hidden = true;
  (input.closest('label') || input).after(box);
  const parts = () => {
    const text = input.value;
    const cut = list ? text.lastIndexOf(',') + 1 : 0;
    return { before: text.slice(0, cut), typed: text.slice(cut).trim() };
  };
  const draw = () => {
    if (document.activeElement !== input) { box.hidden = true; return; }
    const { before, typed } = parts();
    const q = fold(typed);
    const taken = new Set(list ? before.split(',').map((t) => fold(t.trim())).filter(Boolean) : []);
    const rank = (v) => {
      const f = fold(v);
      if (!q) return 2;
      if (f === q) return -1; // already typed in full
      if (f.startsWith(q)) return 0;
      if (f.split(/[\s/&-]+/).some((w) => w.startsWith(q))) return 1;
      return q.length > 1 && f.includes(q) ? 2 : -1; // inside a word: from two letters on
    };
    const shown = values()
      .filter(({ value }) => !taken.has(fold(value)))
      .map((v) => ({ ...v, rank: rank(v.value) }))
      .filter((v) => v.rank >= 0)
      .sort((a, b) => a.rank - b.rank || b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, max);
    box.innerHTML = shown.map((v, i) => `<button type="button" class="chip" data-i="${i}">${esc(v.value)}${v.count ? ` <small>${v.count}</small>` : ''}</button>`).join('');
    box.hidden = !shown.length;
    box.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      const { before: start } = parts();
      input.value = `${start ? `${start.trimEnd()} ` : ''}${shown[Number(b.dataset.i)].value}`;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      box.hidden = true;
    };
  };
  // Tapping a suggestion mustn't take the focus (and the keyboard) away.
  box.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  input.addEventListener('input', draw);
  input.addEventListener('focus', draw);
  input.addEventListener('blur', () => { box.hidden = true; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) { e.preventDefault(); box.hidden = true; } });
}

// How often each value appears among the places (case and accents aside,
// written as most places write it). `split` for fields of several values.
function countValues(texts, { split = false } = {}) {
  const byKey = new Map();
  for (const text of texts) {
    for (const value of (split ? String(text || '').split(',') : [text]).map((t) => String(t || '').trim()).filter(Boolean)) {
      const key = fold(value);
      if (!byKey.has(key)) byKey.set(key, { count: 0, spellings: new Map() });
      const entry = byKey.get(key);
      entry.count++;
      entry.spellings.set(value, (entry.spellings.get(value) || 0) + 1);
    }
  }
  return [...byKey.values()].map(({ count, spellings }) => ({
    value: [...spellings].sort((a, b) => b[1] - a[1])[0][0],
    count,
  }));
}

function peopleDatalist() {
  return `<datalist id="people">${repo.knownPeople().map((p) => `<option value="${esc(p)}">`).join('')}</datalist>`;
}

// `date`: for a new visit, its time instead of now; `offlineId`: the offline
// check-in it finishes, done once the visit is saved; `checkIn`: the visit
// at `index` was just recorded by a check-in ({ created, wasToTry, date }),
// so the X takes it back.
function editVisit(r, index, { date = '', offlineId = '', checkIn = null } = {}) {
  const v = r.visits[index] || { date: date || now(), rating: 0, people: [], notes: '' };
  const isNew = index < 0 || !!checkIn;
  openSheet(`
    <form method="dialog" class="sheet-form">
      <header class="sheet-head"><span></span><h2>${checkIn ? 'Check-in' : index < 0 ? 'New visit' : 'Visit'}</h2><button type="button" class="icon-btn" id="closeVisit" aria-label="${checkIn ? 'Cancel check-in' : 'Close without saving'}">${ICONS.close}</button></header>
      <div class="row date-time">
        <label class="grow">Date <input type="date" name="date" value="${esc(v.date.slice(0, 10))}" required></label>
        <label class="grow">Time <input type="time" name="time" value="${esc(v.date.slice(11, 16))}"></label>
      </div>
      <div class="field"><span>Rating</span>${stars(v.rating, { input: true, name: 'visit', size: 'large' })}</div>
      <div class="field">
        <span>With</span>
        <div class="people" id="people">${v.people.map((p) => `<span class="tag removable" data-person="${esc(p)}">${esc(p)} ×</span>`).join('')}</div>
        <input name="person" list="people" placeholder="Add a person, then Return" autocomplete="off" enterkeyhint="done">
        ${peopleDatalist()}
      </div>
      <label>Notes <textarea name="notes" rows="4">${esc(v.notes)}</textarea></label>
      <div class="sheet-actions">
        ${isNew ? '' : '<button type="button" class="btn danger" id="del">Delete</button>'}
        <button class="btn primary" value="save">${isNew ? 'Add to Journal' : 'Update'}</button>
      </div>
    </form>`, (dlg) => {
    const form = $('form', dlg);
    if (checkIn) dlg.dataset.sticky = '1';
    $('#closeVisit', dlg).addEventListener('click', async () => {
      closeSheet();
      if (checkIn) await undoCheckIn(r.path, checkIn);
    });
    const people = [...v.people];
    const drawPeople = () => {
      $('#people', dlg).innerHTML = people.map((p) => `<span class="tag removable" data-person="${esc(p)}">${esc(p)} ×</span>`).join('');
    };
    const addPerson = () => {
      const input = form.person;
      const name = input.value.trim().replace(/,$/, '');
      if (name && !people.includes(name)) people.push(name);
      input.value = '';
      drawPeople();
    };
    form.person.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addPerson(); }
    });
    form.person.addEventListener('change', addPerson);
    $('#people', dlg).addEventListener('click', (e) => {
      const tag = e.target.closest('[data-person]');
      if (!tag) return;
      people.splice(people.indexOf(tag.dataset.person), 1);
      drawPeople();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      addPerson();
      const date = form.date.value + (form.time.value ? `T${form.time.value.slice(0, 5)}` : '');
      const visit = { date, rating: starValue(dlg, 'visit'), people, notes: form.notes.value.trim() };
      if (index < 0) r.visits.push(visit);
      else r.visits[index] = visit;
      if (index < 0 && r.toTry) r.toTry = false;
      await repo.save(r);
      if (offlineId) await offline.remove(offlineId);
      closeSheet();
      renderDetail(r.path);
    });
    $('#del', dlg)?.addEventListener('click', async () => {
      if (!confirm('Delete this visit?')) return;
      r.visits.splice(index, 1);
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
  });
}

function editDish(r, index) {
  const m = { ...(r.dishes[index] || { name: '', rating: 0, price: '', notes: '', image: '' }) };
  let newImage = null; // a File waiting to be stored
  let removeImage = false;
  openSheet(`
    <form method="dialog" class="sheet-form">
      <header><button type="button" class="text-btn" data-close>Cancel</button><h2>${index < 0 ? 'New dish' : 'Dish'}</h2><button class="text-btn strong" value="save">Save</button></header>
      <div class="dish-image">
        <span class="thumb large" id="dishThumb">${m.image ? `<img data-file="${esc(m.image)}" alt="">` : '<span class="initial">🍽</span>'}</span>
        <div class="stack">
          <button type="button" class="btn" id="pickImage">${m.image ? 'Change image' : 'Add image'}</button>
          <button type="button" class="text-btn danger" id="clearImage"${m.image ? '' : ' hidden'}>Remove image</button>
        </div>
      </div>
      <label>Name <input name="name" value="${esc(m.name)}" required autocomplete="off"></label>
      <div class="field"><span>Rating</span>${stars(m.rating, { input: true, name: 'dish', size: 'large' })}</div>
      <label>Price <input name="price" value="${esc(m.price)}" placeholder="e.g. $14" autocomplete="off"></label>
      <label>Notes <textarea name="notes" rows="3">${esc(m.notes)}</textarea></label>
      ${index >= 0 ? '<button type="button" class="text-btn danger" id="del">Delete dish</button>' : ''}
    </form>`, (dlg) => {
    const form = $('form', dlg);
    $('#pickImage', dlg).addEventListener('click', async () => {
      const [file] = await pickFiles();
      if (!file) return;
      newImage = file;
      removeImage = false;
      $('#dishThumb', dlg).innerHTML = `<img src="${URL.createObjectURL(file)}" alt="">`;
      $('#clearImage', dlg).hidden = false;
      $('#pickImage', dlg).textContent = 'Change image';
    });
    $('#clearImage', dlg).addEventListener('click', () => {
      newImage = null;
      removeImage = true;
      $('#dishThumb', dlg).innerHTML = '<span class="initial">🍽</span>';
      $('#clearImage', dlg).hidden = true;
      $('#pickImage', dlg).textContent = 'Add image';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const old = m.image;
      if (newImage) m.image = await repo.addImage(r, newImage);
      else if (removeImage) m.image = '';
      if (old && old !== m.image) await repo.deleteImage(old);
      Object.assign(m, { name: form.name.value.trim(), rating: starValue(dlg, 'dish'), price: form.price.value.trim(), notes: form.notes.value.trim() });
      if (index < 0) r.dishes.push(m);
      else r.dishes[index] = m;
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
    $('#del', dlg)?.addEventListener('click', async () => {
      if (!confirm(`Delete “${m.name}”?`)) return;
      if (m.image) await repo.deleteImage(m.image);
      r.dishes.splice(index, 1);
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
  });
}

async function addPhotos(r) {
  const files = await pickFiles({ multiple: true });
  if (!files.length) return;
  toast(files.length > 1 ? `Adding ${files.length} photos…` : 'Adding photo…');
  for (const file of files) {
    const path = await repo.addImage(r, file);
    r.photos.push({ file: path, title: '', date: fileDate(file) });
  }
  await repo.save(r);
  renderDetail(r.path);
  if (files.length === 1) editPhoto(r, r.photos.length - 1);
}

function editPhoto(r, index) {
  const p = r.photos[index];
  openSheet(`
    <form method="dialog" class="sheet-form photo-sheet">
      <header><button type="button" class="text-btn" data-close>Cancel</button><h2>Photo</h2><button class="text-btn strong" value="save">Save</button></header>
      <div class="photo-large"><img data-file="${esc(p.file)}" alt="${esc(p.title)}"></div>
      <label>Title <input name="title" value="${esc(p.title)}" placeholder="Give this photo a title" autocomplete="off" enterkeyhint="done"></label>
      <label>Date <input type="date" name="date" value="${esc(p.date.slice(0, 10))}"></label>
      <div class="row spread">
        ${index > 0 ? '<button type="button" class="btn" id="cover">Use as cover</button>' : '<span class="muted small">Cover photo</span>'}
        <button type="button" class="text-btn danger" id="del">Delete photo</button>
      </div>
    </form>`, (dlg) => {
    const form = $('form', dlg);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      p.title = form.title.value.trim();
      p.date = form.date.value;
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
    $('#cover', dlg)?.addEventListener('click', async () => {
      p.title = form.title.value.trim();
      p.date = form.date.value;
      r.photos.splice(index, 1);
      r.photos.unshift(p);
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
    $('#del', dlg).addEventListener('click', async () => {
      if (!confirm('Delete this photo?')) return;
      r.photos.splice(index, 1);
      await repo.deleteImage(p.file);
      await repo.save(r);
      closeSheet();
      renderDetail(r.path);
    });
  });
}

// --- add / edit ---

// `resume`: an offline check-in (offline.js) to finish: its search runs
// around where it was saved, and the visit gets its time.
function renderEdit(path, params, resume = null) {
  const existing = path ? repo.get(path) : null;
  if (path && !existing) return notFound();
  const r = existing ? { ...existing } : newRestaurant({ toTry: params.get('totry') === '1' });
  setTitle(existing ? `Edit ${r.name}` : resume ? 'Offline check-in' : 'New place');
  const back = existing ? link(existing.path) : resume ? '#/' : r.toTry ? '#/totry' : homeOf(r);
  const visitDate = resume?.date || now();
  const checkingIn = !resume && params.get('checkin') === '1';
  // Where an offline check-in was saved, to look at on a map.
  const resumeMaps = resume && resume.lat !== null
    ? `<span class="resume-maps">Where you were: ${pointLinks(resume.lat, resume.lon, resume.query || 'Offline check-in')
      .map(([label, href]) => `<a href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`).join(' · ')}</span>`
    : '';

  main.innerHTML = `
    <header class="bar">
      <a class="text-btn" href="${back}">Cancel</a>
      <h1 class="center">${existing ? 'Edit' : resume ? 'Offline check-in' : 'New place'}</h1>
      <button class="text-btn strong" form="editForm" id="saveBtn"${existing ? '' : ' hidden'}>Save</button>
    </header>
    ${existing ? '' : `
    <section class="place-picker" id="placePicker">
      ${resume ? `<p class="resume-note">Saved offline on <strong>${esc(formatDateTime(resume.date))}</strong>${
        resume.lat === null ? '' : ', searching around where you were then'}. Pick the place to check in there at that time.${resumeMaps}</p>` : ''}
      <form class="search-row" id="placeSearch" role="search">
        <span class="search-field"><input type="search" id="placeQuery" placeholder="Search for a place" autocomplete="off" enterkeyhint="search" aria-label="Search for a place"><button type="button" class="search-clear" aria-label="Clear search">${ICONS.clear}</button></span>
      </form>
      ${checkingIn ? SAVE_OFFLINE : ''}
      <p class="muted small picker-status" id="placeStatus"></p>
      <ul class="place-list" id="placeResults"></ul>
      <p class="muted small place-credit" id="placeCredit"></p>
      <button type="button" class="btn more-places" id="moreFoursquare" hidden></button>
      <button type="button" class="text-btn custom-place" id="customPlace">Not there? Add a custom location</button>
      <ol class="search-steps" id="placeSteps" aria-label="Search steps"></ol>
    </section>`}
    <form id="editForm" class="edit-form"${existing ? '' : ' hidden'}>
      ${existing ? '' : '<button type="button" class="text-btn back-to-search" id="backToSearch">‹ Search again</button>'}
      <label>Name <input name="name" value="${esc(r.name)}" required autocomplete="off"></label>
      <div class="field"><span>Rating</span>${stars(r.rating, { input: true, size: 'large' })}</div>
      <label class="check"><input type="checkbox" name="toTry"${r.toTry ? ' checked' : ''}> I want to try this place</label>
      ${existing ? '' : `<p class="muted small visit-note" id="visitNote"${r.toTry ? ' hidden' : ''}>Saving also adds a visit for ${esc(formatDateTime(visitDate))}.</p>`}
      <label>Type <input name="type" value="${esc(r.type)}" placeholder="e.g. Restaurant, Bar, Museum" autocomplete="off"></label>
      <label><span id="cuisineLabel">${isFoodPlace(r) ? 'Cuisine' : 'Category'}</span> <input name="cuisine" value="${esc(r.cuisine)}" placeholder="${isFoodPlace(r) ? 'e.g. Thai, Pizza' : 'e.g. Art, History'}" autocomplete="off"></label>
      <label>Address <input name="address" value="${esc(r.address)}" autocomplete="off"></label>
      ${existing ? '' : '<p class="muted small" id="addressNote" role="status" hidden></p>'}
      <div class="two">
        <label>City <input name="city" value="${esc(r.city)}" autocomplete="off"></label>
        <label>State / region <input name="state" value="${esc(r.state)}" autocomplete="off"></label>
      </div>
      <label>Country <input name="country" value="${esc(r.country)}" autocomplete="off"></label>
      <div class="field location-field">
        <label for="locationInput">Location <small class="muted">(latitude, longitude)</small></label>
        <div class="location-row">
          <input id="locationInput" name="location" value="${r.lat === null || r.lon === null ? '' : `${r.lat}, ${r.lon}`}" placeholder="e.g. 35.0737, -85.0931" autocomplete="off" autocapitalize="off" spellcheck="false">
          <button type="button" class="btn" id="findLocation">From the address</button>
        </div>
        <p class="muted small location-note" id="locationNote" role="status"></p>
      </div>
      <label>Website <input name="website" inputmode="url" value="${esc(r.website)}" autocomplete="off"></label>
      <label>Phone <input name="phone" type="tel" value="${esc(r.phone)}" autocomplete="off"></label>
      <label>Tags <input name="tags" value="${esc(r.tags.join(', '))}" list="tagList" placeholder="comma separated" autocomplete="off"></label>
      <datalist id="tagList">${repo.knownTags().map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
      <label>Notes <small class="muted">(Markdown)</small><textarea name="notes" rows="6">${esc(r.notes)}</textarea></label>
      <input type="hidden" name="lat" value="${r.lat ?? ''}"><input type="hidden" name="lon" value="${r.lon ?? ''}">
      <input type="hidden" name="countryCode" value="${esc(r.countryCode)}">
      <input type="hidden" name="foursquareId" value="${esc(r.foursquareId)}">
    </form>`;

  const form = $('#editForm');

  // "Cuisine" for places to eat and drink, "Category" for the rest.
  const labelCuisine = () => {
    const food = isFoodPlace({ type: form.type.value.trim() });
    $('#cuisineLabel').textContent = food ? 'Cuisine' : 'Category';
    form.cuisine.placeholder = food ? 'e.g. Thai, Pizza' : 'e.g. Art, History';
  };
  form.type.addEventListener('input', labelCuisine);

  // Suggestions from the journal for Type, and for Cuisine (or Category)
  // among places of the same sort: food ones for a place to eat.
  const others = repo.all().filter((x) => x.path !== r.path);
  const types = countValues(others.map((x) => x.type));
  for (const t of PLACE_TYPES) if (!types.some((v) => fold(v.value) === fold(t))) types.push({ value: t, count: 0 });
  suggestValues(form.type, () => types);
  const cuisines = new Map(); // food? → values
  suggestValues(form.cuisine, () => {
    const food = isFoodPlace({ type: form.type.value.trim() });
    if (!cuisines.has(food)) cuisines.set(food, countValues(others.filter((x) => isFoodPlace(x) === food).map((x) => x.cuisine), { split: true }));
    return cuisines.get(food);
  }, { list: true });

  if (!existing) {
    setUpPlacePicker(form, labelCuisine, resume ? resume.query : params.get('q') || '', {
      at: resume && resume.lat !== null ? { lat: resume.lat, lon: resume.lon } : null,
      visit: resume ? { date: resume.date, offlineId: resume.id } : null,
      checkingIn,
    });
    form.toTry.addEventListener('change', () => { $('#visitNote').hidden = form.toTry.checked; });
  }

  // The location: typed or pasted in, found from the address, or filled in by
  // the place search (into the hidden lat and lon). Once set here, saving
  // doesn't look the address up again.
  const locInput = $('#locationInput');
  const locNote = $('#locationNote');
  let locationSet = false;
  const showLocation = (message = '') => {
    const at = parseLatLon(locInput.value);
    if (at === undefined) {
      locNote.textContent = 'Not a location: type it as latitude, longitude (e.g. 35.0737, -85.0931), or paste a map link.';
      locNote.classList.add('error');
      return;
    }
    locNote.classList.remove('error');
    locNote.innerHTML = [message ? esc(message) : '', at
      ? `Check it on ${pointLinks(at.lat, at.lon, form.name.value || 'Location').map(([label, href]) => `<a href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`).join(' or ')}.`
      : ''].filter(Boolean).join(' ');
  };
  const setLocation = (at, message) => {
    form.lat.value = at ? at.lat : '';
    form.lon.value = at ? at.lon : '';
    locInput.value = at ? `${at.lat}, ${at.lon}` : '';
    showLocation(message);
  };
  locInput.addEventListener('input', () => {
    locationSet = true;
    const at = parseLatLon(locInput.value);
    if (at !== undefined) { form.lat.value = at ? at.lat : ''; form.lon.value = at ? at.lon : ''; }
    showLocation();
  });
  // The place search filled in the form (places.js results come with a location).
  form.addEventListener('placefilled', () => {
    const lat = form.lat.value === '' ? null : Number(form.lat.value);
    setLocation(lat === null ? null : { lat, lon: Number(form.lon.value) });
  });
  const addressOf = () => ({ address: form.address.value.trim(), city: form.city.value.trim(), state: form.state.value.trim(), country: form.country.value.trim(), countryCode: form.countryCode.value.trim() });
  // Rounded to about 10 cm, as a map shows it.
  const rounded = (at) => ({ lat: Math.round(at.lat * 1e6) / 1e6, lon: Math.round(at.lon * 1e6) / 1e6 });
  const STREET_ONLY = 'Only the street was found (the map has no house numbers there), so this is somewhere along it: check it, or type the location.';
  $('#findLocation').addEventListener('click', async (e) => {
    const where = addressOf();
    if (!where.address) { showLocation('Type the address first.'); return; }
    if (!navigator.onLine) { showLocation('You are offline.'); return; }
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Finding…';
    try {
      const found = await locationOf(where);
      if (found) {
        locationSet = true;
        setLocation(rounded(found), found.exact ? 'Found from the address.' : STREET_ONLY);
      } else {
        showLocation('That address isn’t on OpenStreetMap: type the location instead.');
      }
    } catch {
      showLocation('The address lookup is not available right now.');
    } finally {
      b.disabled = false;
      b.textContent = 'From the address';
    }
  });
  showLocation();

  // The address as it was, to tell whether it changed.
  const whereKey = (x) => [x.address, x.city, x.state, x.country].map((s) => String(s || '').trim().toLowerCase()).join('|');
  const whereBefore = whereKey(r);
  let saving = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    const f = form.elements;
    if (parseLatLon(locInput.value) === undefined) { locInput.focus(); showLocation(); return; }
    Object.assign(r, {
      name: f.name.value.trim(),
      rating: starValue(form),
      toTry: f.toTry.checked,
      type: f.type.value.trim(),
      cuisine: f.cuisine.value.trim(),
      address: f.address.value.trim(),
      city: f.city.value.trim(),
      state: f.state.value.trim(),
      country: f.country.value.trim(),
      countryCode: f.countryCode.value.trim(),
      foursquareId: f.foursquareId.value.trim(),
      website: f.website.value.trim(),
      phone: f.phone.value.trim(),
      tags: f.tags.value.split(',').map((t) => t.trim()).filter(Boolean),
      notes: f.notes.value.trim(),
      lat: f.lat.value === '' ? null : Number(f.lat.value),
      lon: f.lon.value === '' ? null : Number(f.lon.value),
    });
    if (!r.name) return;
    // An address typed in (or changed) without a location to go with it:
    // look it up, so the place is on the map. A place picked from the search
    // already has one, and keeps it unless its address was changed.
    const changed = whereKey(r) !== whereBefore;
    const picked = !existing && r.lat !== null;
    if (r.address && navigator.onLine && !locationSet && (r.lat === null || (changed && !picked))) {
      saving = true;
      const button = $('#saveBtn');
      button.disabled = true;
      button.textContent = 'Finding…';
      try {
        const found = await Promise.race([locationOf(r), new Promise((resolve) => setTimeout(() => resolve(undefined), 8000))]);
        if (found) {
          Object.assign(r, rounded(found));
          if (!found.exact) toast('Saved. Only the street was found, so the pin is somewhere along it: edit the place to set its location.');
        } else if (found === null && r.lat === null) {
          toast('Saved. That address isn’t on OpenStreetMap, so the place isn’t on the map: edit it to type its location.');
        }
      } catch {}
    }
    // A new place that isn't just "to try" was visited: record a visit for now,
    // with the rating given here.
    if (!existing && !r.toTry) r.visits = [{ date: visitDate, rating: r.rating, people: [], notes: '' }];
    const saved = await repo.save(r, { rename: true });
    if (resume) await offline.remove(resume.id);
    location.replace(link(saved.path));
  });
}

// New restaurant: first pick a place (food places nearby, filtered as you type;
// press Search to look further), or open the empty form for a custom one.
// Set when "Add visit" on the new-restaurant screen opens a restaurant.
let pendingVisit = null; // { path, index }: open that visit (-1: a new one) on the place's page

// --- check in (the + on the Timeline) ---
// The places right around you, closest first: the ones in your journal and
// the ones OpenStreetMap knows. Tapping one records a visit for now and opens
// it to add a rating, people and notes. The search box at the top filters
// them as you type; Search (or "Not here?") leads to the full search.

const SEARCH_RANGE = 32000; // meters: about how far Search looks (places.js: searchPlaces)
const CHECKIN_RADIUS = 600; // meters: "here" is a short walk at most
const WIDER_RADIUS = 3000; // meters: where to look when little is that close

// Places around `here` from OpenStreetMap: one request to Overpass and, at
// the same time, Nominatim's slower search for places to eat and drink and
// things to see (one kind a second; places.js: nearbyPlaces), so an Overpass
// that is slow or down costs nothing. When Overpass answers, Nominatim stops.
// `onSoFar(places)` gets Nominatim's places as they come; `onBackup(n, of)`
// its progress once Overpass has failed. Resolves to { overpass, nominatim }
// (overpass is null when it failed); rejects when both fail.
async function placesNear(here, { meters, only = '', size, onSoFar = () => {}, onBackup = () => {} }) {
  const stop = new AbortController();
  let sofar = [];
  let progress = [0, 0];
  let overpassFailed = false;
  const slow = nearbyPlaces(here, (places) => { sofar = places; if (!stop.signal.aborted) onSoFar(places); }, {
    size,
    signal: stop.signal,
    onStep: (n, of) => { progress = [n, of]; if (overpassFailed) onBackup(n, of); },
  });
  slow.catch(() => {});
  try {
    const overpass = await placesAround(here, meters, { only });
    stop.abort();
    return { overpass, nominatim: sofar };
  } catch {
    overpassFailed = true;
    onBackup(...progress);
    return { overpass: null, nominatim: await slow };
  }
}

async function checkIn(place) {
  const visit = { date: now(), rating: 0, people: [], notes: '' };
  let r = place.mine ? { ...place.mine } : null;
  if (!r && !place.city && navigator.onLine && Number.isFinite(place.lat)) {
    // (Places from places.js: placesAround often come without a town.)
    try {
      const found = await addressAt(place);
      if (found) {
        place = { ...place, street: place.street || found.street, city: found.city, state: place.state || found.state,
          country: found.country, countryCode: place.countryCode || found.countryCode };
      }
    } catch {}
  }
  if (!r) {
    r = newRestaurant({
      name: place.name, type: place.type || '', cuisine: place.cuisine || '',
      address: place.street ?? place.address ?? '', city: place.city || '', state: place.state || '',
      country: place.country || '', countryCode: place.countryCode || '', website: place.website || '', phone: place.phone || '',
      lat: Number.isFinite(place.lat) ? place.lat : null, lon: Number.isFinite(place.lon) ? place.lon : null,
    });
  }
  const wasToTry = !!r.toTry;
  r.visits = [visit, ...r.visits];
  r.toTry = false; // been there now
  const saved = await repo.save(r);
  toast(`Checked in at ${saved.name}`);
  pendingVisit = { path: saved.path, index: 0, checkIn: { created: !place.mine, wasToTry, date: visit.date } };
  location.replace(link(saved.path));
}

// The X on a check-in's visit: as if it hadn't happened. The visit goes; a
// place the check-in added goes too, and a place to try is one again.
async function undoCheckIn(path, { created, wasToTry, date }) {
  const r = repo.get(path);
  if (r) {
    const i = r.visits.findIndex((v) => v.date === date);
    const visits = r.visits.filter((_, j) => j !== (i < 0 ? 0 : i));
    if (created && !visits.length) await repo.remove(r);
    else await repo.save({ ...r, visits, toTry: wasToTry || r.toTry });
  }
  toast('Check-in cancelled');
  location.replace('#/');
}

function renderCheckIn() {
  setTitle('Check in');
  main.innerHTML = `
    <header class="bar">
      <a class="text-btn" href="#/">Cancel</a>
      <h1 class="center">Check in</h1>
      <button type="button" class="icon-btn" id="refreshCheckin" aria-label="Refresh: find places around you again">${ICONS.refresh}</button>
    </header>
    <section class="place-picker checkin" id="checkinRoot">
      <div class="pull-hint" id="pullHint" aria-hidden="true"></div>
      <form class="search-row" id="checkinSearch" role="search">
        <span class="search-field"><input type="search" id="checkinQuery" placeholder="Search for a place" autocomplete="off" enterkeyhint="search" aria-label="Search for a place"><button type="button" class="search-clear" aria-label="Clear search">${ICONS.clear}</button></span>
      </form>
      ${SAVE_OFFLINE}
      <p class="muted small picker-status" id="checkinStatus" role="status">Finding places around you…</p>
      <ul class="place-list" id="checkinList"></ul>
      <p class="muted small place-credit" id="checkinCredit"></p>
      <a class="text-btn custom-place" href="#/new?checkin=1" id="checkinMore">Not here? Search for a place</a>
      <ol class="search-steps" id="checkinSteps" aria-label="Search steps"></ol>
    </section>`;
  const list = $('#checkinList');
  const status = $('#checkinStatus');
  const input = $('#checkinQuery');
  const journal = repo.all();
  let shown = [];
  let lastDraw = null; // [here, nearby], to filter again as you type
  let note = '';       // what the status says without a search
  let nearest = [];    // all of them, closest first, before filtering
  let around = [];     // every business within CHECKIN_RADIUS (places.js: placesAround), once it arrives
  const radius = formatDistance(CHECKIN_RADIUS);
  const steps = stepLine($('#checkinSteps'), [
    ['loc', 'Location', 'Where you are, from this device'],
    ['journal', 'Journal', 'The places in your journal, closest first'],
    ['around', 'Nearby', `Every named place within about ${radius}, from OpenStreetMap: one request to Overpass, and meanwhile the places to eat and drink and things to see through Nominatim (one kind a second; “backup” when Overpass doesn't answer)`],
    ['wider', '3 km', 'Places to eat and drink and things to see about 3 km around, the same way, when fewer than 3 places are close'],
  ]);

  // The full search, with what was typed.
  const searchLink = () => {
    const q = input.value.trim();
    return q ? `#/new?checkin=1&q=${encodeURIComponent(q)}` : '#/new?checkin=1';
  };
  // How far Search looks (places.js: searchPlaces, about 0.3° either way).
  const searchRange = `about ${formatDistance(SEARCH_RANGE)}`;
  // The link under the list says what Search will look for, and how far.
  const updateMore = () => {
    const q = input.value.trim();
    const more = $('#checkinMore');
    more.href = searchLink();
    more.textContent = q ? `Not listed? Search for “${q}” within ${searchRange}` : 'Not here? Search for a place';
  };
  const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const showStatus = (text) => {
    note = text;
    const q = input.value.trim();
    if (!q || !lastDraw) { status.textContent = text; return; }
    const searchable = $('#saveOffline').hidden;
    status.textContent = !searchable
      ? `${shown.length ? 'Only places in your journal' : `Nothing in your journal matches “${q}”`}: the place search is not available right now.`
      : shown.length
      ? `Press Search to look for “${q}” within ${searchRange}.`
      : `Nothing listed matches “${q}”. This list has the places OpenStreetMap knows within about ${formatDistance(CHECKIN_RADIUS)} and the places in your journal. Press Search to look for any kind of place within ${searchRange}.`;
  };

  const draw = (here, nearby) => {
    lastDraw = [here, nearby];
    // The same place from both searches has the same id: Nominatim's (with the town) wins.
    nearby = [...nearby, ...around.filter((a) => !nearby.some((n) => n.id === a.id))];
    const covered = new Set();
    const places = nearby.map((p) => {
      const mine = findInJournal(p, journal);
      if (mine) covered.add(mine);
      return { ...p, mine };
    });
    for (const r of journal) {
      if (covered.has(r) || r.lat === null || r.lon === null) continue;
      places.push({ id: `journal:${r.path}`, name: r.name, lat: r.lat, lon: r.lon, address: [r.address, r.city].filter(Boolean).join(', '), mine: r });
    }
    const close = eachPlaceOnce(places.map((p) => ({ ...p, distance: distance(here, p) })).sort((a, b) => a.distance - b.distance));
    nearest = close;
    const q = fold(input.value.trim());
    if (q) {
      // Typed: any of them whose name (or kind) matches, however far.
      shown = close.filter((p) => fold(`${p.mine?.name || p.name} ${p.kind || ''} ${p.cuisine || ''} ${p.mine?.type || ''} ${p.mine?.cuisine || ''}`).includes(q));
    } else {
      // Very close first; if little is that close, the nearest ten anyway.
      shown = close.filter((p) => p.distance <= CHECKIN_RADIUS);
      if (shown.length < 3) shown = close.slice(0, 10);
    }
    shown = shown.slice(0, 40);
    list.innerHTML = shown.map((p, i) => `
      <li${p.mine ? ' class="in-journal"' : ''}><button type="button" data-i="${i}">
        <span class="place-text"><strong>${esc(p.mine?.name || p.name)}</strong><small>${esc((p.mine?.address && [p.mine.address, p.mine.city].filter(Boolean).join(', ')) || p.address || p.kind || '')}</small>${
          p.mine ? `<span class="journal-note">✓ ${esc(journalNote(p.mine))}</span>` : ''}</span>
        <span class="place-dist muted">${esc(formatDistance(p.distance))}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button></li>`).join('');
    $('#checkinCredit').innerHTML = shown.some((p) => !p.id.startsWith('journal:'))
      ? `Places © <a href="${OSM_COPYRIGHT}" target="_blank" rel="noopener">OpenStreetMap contributors</a>` : '';
  };

  input.addEventListener('input', () => {
    updateMore();
    if (!lastDraw) return; // no location: Search still works
    draw(...lastDraw);
    showStatus(note);
  });
  $('#checkinSearch').addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value.trim()) location.hash = searchLink();
  });
  $('#saveOfflineBtn').addEventListener('click', (e) => saveOfflineCheckIn(input.value, e.currentTarget));

  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || b.disabled) return;
    b.disabled = true;
    await checkIn(shown[Number(b.dataset.i)]);
  });

  // Finds the location (a fresh one when refreshing) and the places around it.
  // A newer load replaces an older one still running.
  let loads = 0;
  const load = async ({ fresh = false } = {}) => {
    const run = ++loads;
    const current = () => run === loads && $('#checkinList');
    showStatus(fresh ? 'Finding where you are…' : 'Finding places around you…');
    for (const id of ['journal', 'around', 'wider']) steps.set(id, 'pending');
    steps.set('loc', 'active');
    const here = await locate({ fresh });
    if (!current()) return; // left the screen, or a newer load
    if (!here) {
      steps.set('loc', 'failed', locate.denied ? 'not allowed' : '');
      for (const id of ['journal', 'around', 'wider']) steps.set(id, 'skipped');
      status.innerHTML = locate.denied
        ? 'Allow location access to check in at the places around you, or <a href="#/new?checkin=1">search for a place</a>.'
        : 'Your location is not available. <a href="#/new?checkin=1">Search for a place</a> instead.';
      if (!navigator.onLine) offerOfflineSave();
      return;
    }
    around = [];
    steps.set('loc', 'done');
    draw(here, []);
    steps.set('journal', 'done', journal.filter((r) => r.lat !== null && r.lon !== null).length);
    offerOfflineSave(!navigator.onLine);
    showStatus(navigator.onLine ? 'Finding places around you…' : 'You are offline: only places in your journal.');
    if (!navigator.onLine) {
      for (const id of ['around', 'wider']) steps.set(id, 'skipped', 'offline');
      return;
    }
    // Every named place close by (places to eat and drink, shops, sights…);
    // where fewer than 3 are that close, the places to eat and drink and
    // things to see about 3 km around. Each from Overpass and Nominatim at
    // once (placesNear), listed as they come.
    let nearby = []; // from Nominatim, and the wider search
    const add = (more) => { nearby = [...nearby, ...more.filter((f) => !nearby.some((n) => n.id === f.id))]; };
    let found = false; // anything from OpenStreetMap
    const ask = async (id, options) => {
      steps.set(id, 'active');
      const before = nearby;
      try {
        const got = await placesNear(here, {
          ...options,
          onSoFar: (sofar) => { if (current()) draw(here, [...before, ...sofar]); },
          onBackup: (n, of) => { if (current()) steps.set(id, 'active', of ? `backup ${n}/${of}` : 'backup'); },
        });
        if (!current()) return null;
        add(got.nominatim);
        found = true;
        steps.set(id, 'done', got.overpass ? got.overpass.length : `${got.nominatim.length} by backup`);
        return got;
      } catch {
        if (current()) steps.set(id, 'failed');
        return null;
      }
    };
    const first = await ask('around', { meters: CHECKIN_RADIUS, size: 0.006 });
    if (!current()) return;
    around = first?.overpass || [];
    draw(here, nearby);
    const close = nearest.filter((p) => p.distance <= CHECKIN_RADIUS && !p.id.startsWith('journal:')).length;
    if (close < 3) {
      showStatus(`${close ? 'Little' : 'Nothing'} on OpenStreetMap within about ${radius}; looking a little further…`);
      const wider = await ask('wider', { meters: WIDER_RADIUS, only: 'nearby', size: 0.03 });
      if (!current()) return;
      if (wider?.overpass) add(wider.overpass);
      draw(here, nearby);
    } else steps.set('wider', 'skipped', 'not needed');
    if (found) {
      showStatus(!nearest.length ? 'Nothing found around you. Search for a place instead.'
        : nearest[0].distance > CHECKIN_RADIUS ? `Nothing within about ${radius}; the nearest places:` : '');
    } else {
      offerOfflineSave();
      showStatus('Places around you are not available right now; showing the ones in your journal.');
    }
  };

  // Pull down (at the top of the screen) or the refresh button: look again.
  const hint = $('#pullHint');
  const PULL = 64; // px to pull before letting go refreshes
  let refreshing = false;
  const showPull = (px, text) => {
    hint.style.height = `${px}px`;
    hint.textContent = text ?? (px >= PULL ? 'Release to refresh' : px > 8 ? 'Pull to refresh' : '');
  };
  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;
    hint.classList.add('settle');
    showPull(40, 'Refreshing…');
    $('#refreshCheckin').disabled = true;
    try { await load({ fresh: true }); } finally {
      refreshing = false;
      if ($('#checkinList')) { showPull(0, ''); $('#refreshCheckin').disabled = false; }
    }
  };
  $('#refreshCheckin').addEventListener('click', refresh);
  const root = $('#checkinRoot');
  let startY = null;
  let pulled = 0;
  root.addEventListener('touchstart', (e) => {
    startY = window.scrollY <= 0 && !refreshing && e.touches.length === 1 ? e.touches[0].clientY : null;
    pulled = 0;
    hint.classList.remove('settle');
  }, { passive: true });
  root.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    pulled = Math.max(0, Math.min(96, (e.touches[0].clientY - startY) * 0.5));
    showPull(pulled);
  }, { passive: true });
  const letGo = (e) => {
    if (startY === null) return;
    startY = null;
    if (pulled >= PULL && e.type === 'touchend') refresh(); // not when the system cancels the touch
    else { hint.classList.add('settle'); showPull(0, ''); }
  };
  root.addEventListener('touchend', letGo);
  root.addEventListener('touchcancel', letGo);

  load();
}

// How a journal restaurant shows up in place results.
function journalNote(r) {
  const last = lastVisit(r);
  if (last) return `Visited ${formatDate(last)}`;
  if (r.toTry) return 'On your to-try list';
  return 'In your journal';
}

// Phones only show the keyboard for an input focused during the tap itself,
// and the search box doesn't exist yet when "+" is tapped. So the tap focuses
// a hidden input (the keyboard opens), and focusSearch hands focus over once
// the screen is drawn; the keyboard stays open. Without a tap, touch screens
// get no focus at all rather than a box that looks focused without a cursor.
let keyboardBridge = null;
const touchScreen = matchMedia('(pointer: coarse)').matches;
document.addEventListener('click', (e) => {
  if (!touchScreen || !e.target.closest?.('a[href^="#/new"]')) return;
  keyboardBridge?.remove();
  const bridge = document.createElement('input');
  bridge.setAttribute('aria-hidden', 'true');
  bridge.tabIndex = -1;
  bridge.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0';
  document.body.append(bridge);
  bridge.focus({ preventScroll: true });
  keyboardBridge = bridge;
  setTimeout(() => { if (keyboardBridge === bridge) { bridge.remove(); keyboardBridge = null; } }, 3000);
}, true);

function focusSearch(input) {
  if (touchScreen && !keyboardBridge) return;
  input.focus({ preventScroll: true });
  keyboardBridge?.remove();
  keyboardBridge = null;
}

// `query`: text to search for straight away (from the check-in screen's box).
// `at`: search around there instead of the device's position; `visit`:
// { date, offlineId } for a place already in the journal (an offline check-in);
// `checkingIn`: offer to save an offline check-in when search is unavailable.
function setUpPlacePicker(form, onFill = () => {}, query = '', { at = null, visit = null, checkingIn = false } = {}) {
  const journal = repo.all();
  const picker = $('#placePicker');
  const input = $('#placeQuery');
  const list = $('#placeResults');
  const status = $('#placeStatus');
  focusSearch(input);
  // Adding a place to try: Search looks everywhere, not just around here.
  const anywhere = () => form.toTry.checked;
  if (anywhere()) input.placeholder = 'Name, town';
  let nearby = [];   // places around the device
  let found = null;  // results of the last Search, for `foundFor`
  let foundFor = '';
  let shown = [];
  let nearbyNote = '';

  // One entry per place: OpenStreetMap sometimes has a place as both a point and a building.
  const withoutDuplicates = (places) => {
    const seen = new Set();
    return places.filter((p) => {
      const key = Number.isFinite(p.lat) && Number.isFinite(p.lon) ? `${fold(p.name)}@${p.lat.toFixed(3)},${p.lon.toFixed(3)}` : p.id;
      if (seen.has(p.id) || seen.has(key)) return false;
      seen.add(p.id).add(key);
      return true;
    });
  };
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  // The places to list: with the journal entry each stands for, and once
  // each, also when OpenStreetMap has the shop, the fuel station and the
  // building (model.js). One of another name than the entry's stays apart: it
  // may be the place to add.
  const listed = (places) => eachPlaceOnce(places.map((p) => ({ ...p, mine: p.mine || findInJournal(p, journal) })), { byName: true });

  // Restaurants in the journal (visited or to try) are offered too (also
  // offline), unless a nearby place already stands for them. Before anything
  // is typed: with a location, those within about 5 miles, by distance;
  // without one, all of them, most recent first. Typing finds any of them,
  // however far away.
  const SAVED_RADIUS = 8000; // meters
  let position = null;
  const saved = journal.filter((r) => r.visits.length || r.toTry).map((r) => ({
    id: `journal:${r.path}`,
    name: r.name,
    kind: r.type,
    type: r.type,
    cuisine: r.cuisine,
    address: [r.address, r.city, r.state].filter(Boolean).join(', '),
    street: r.address,
    city: r.city,
    state: r.state,
    country: r.country,
    countryCode: r.countryCode,
    website: r.website,
    phone: r.phone,
    lat: r.lat ?? NaN,
    lon: r.lon ?? NaN,
    mine: r,
  }));
  // The steps at the bottom (Settings → Search steps). Search and Foursquare
  // describe the text in `stepsFor`; typing something else sets them back.
  const steps = stepLine($('#placeSteps'), [
    ['loc', 'Location', at ? 'Where you were when you saved the check-in' : 'Where you are, from this device'],
    ['journal', 'Journal', 'The places in your journal (also offline)'],
    ['nearby', 'Nearby', 'Places to eat and drink and things to see about 3 km around, from OpenStreetMap: one request to Overpass, and meanwhile through Nominatim (one kind a second; “backup” when Overpass doesn\'t answer)'],
    ['search', 'Search', `Press Search: your text about ${formatDistance(SEARCH_RANGE)} around, then anywhere if nothing is found (OpenStreetMap, through Nominatim)`],
    ['fsq', 'Foursquare', 'Through this app’s server when OpenStreetMap has no place for your text, when typing pauses with nothing matching, or by its button (needs you signed in)'],
  ]);
  let stepsFor = '';
  const foursquareIdle = () => {
    if (!sync.state.fallbackSearch) steps.set('fsq', 'skipped', 'off');
    else if (!navigator.onLine) steps.set('fsq', 'skipped', 'offline');
    else steps.set('fsq', 'pending');
  };
  foursquareIdle();
  const latest = (r) => lastVisit(r) || r.created || '';
  const byLatest = [...saved].sort((a, b) => latest(b.mine).localeCompare(latest(a.mine)));
  steps.set('journal', 'done', saved.length);
  let candidatesFor = null;
  let candidateList = [];
  const candidates = () => {
    if (candidatesFor === nearby && candidateList.position === position) return candidateList;
    // Nearby places that are in the journal know it, so they can be told apart.
    const near = nearby.map((p) => ({ ...p, mine: findInJournal(p, journal) }));
    const covered = new Set(near.map((p) => p.mine).filter(Boolean));
    const extra = (position ? saved : byLatest).filter((p) => !covered.has(p.mine)).map((p) => {
      const away = position ? (Number.isFinite(p.lat) ? distance(position, p) : Infinity) : undefined;
      return { ...p, distance: away, far: away > SAVED_RADIUS };
    });
    candidateList = position
      ? [...near, ...extra].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
      : [...near, ...extra];
    candidateList.position = position;
    candidatesFor = nearby;
    return candidateList;
  };

  // Search results and journal places together: places (not streets or
  // towns) first, then the closest, wherever they came from. Without a
  // location, as they are.
  const closestFirst = (places) => {
    if (!position) return places;
    const isPlace = (p) => (p.venue || p.mine || p.source === 'foursquare' ? 0 : 1);
    const away = (p) => p.distance ?? (Number.isFinite(p.lat) && Number.isFinite(p.lon) ? distance(position, p) : Infinity);
    return places.map((p) => ({ ...p, distance: away(p) })).sort((a, b) => isPlace(a) - isPlace(b) || a.distance - b.distance);
  };

  // Adding a place to try: places already in the journal only show up when
  // they match what was typed.
  const nearbyMatching = (q) => {
    const fq = fold(q);
    const fits = !q ? (p) => !p.far && !(anywhere() && p.mine)
      : (p) => fold(`${p.name} ${p.cuisine} ${p.kind}`).includes(fq);
    return eachPlaceOnce(candidates().filter(fits), { byName: true });
  };

  // Fallback search (Foursquare, through our server; only when the server has a
  // key): when OpenStreetMap has nothing for what was typed, either after a
  // Search or once typing has paused long enough to look finished.
  // The button under the results adds Foursquare's results to what is shown,
  // for a search Foursquare hasn't answered yet.
  let foundNote = '';      // shown above Search results, e.g. where they came from
  let foursquareFor = '';  // the text Foursquare was last asked about
  let nearbyLoading = true;
  let typingTimer = 0;
  const TYPING_PAUSE = 1500;
  const moreButton = $('#moreFoursquare');
  const fallbackReady = (q) => sync.state.fallbackSearch && navigator.onLine && q.length >= 3;
  const runFallback = async (q, { extend = false } = {}) => {
    status.textContent = extend ? 'Searching Foursquare…' : 'Not on OpenStreetMap. Searching Foursquare…';
    stepsFor = q;
    steps.set('fsq', 'active');
    moreButton.disabled = true;
    moreButton.textContent = 'Searching Foursquare…';
    try {
      const results = await fallbackSearch(q, apiBase, at || undefined, { anywhere: anywhere() });
      if (input.value.trim() !== q) return;
      steps.set('fsq', 'done', results.length);
      const before = extend ? (found ?? nearbyMatching(q)) : [];
      // Restaurants from Foursquare go above results that are only streets or towns.
      const first = !before.some((p) => p.venue || p.mine);
      found = listed(withoutDuplicates(first ? [...results, ...before] : [...before, ...results]));
      if (!extend) found = closestFirst(found);
      foundFor = q;
      foursquareFor = q;
      const added = found.length - before.length;
      foundNote = !extend ? 'Not on OpenStreetMap. Results from Foursquare.'
        : added ? `Added ${added} result${added > 1 ? 's' : ''} from Foursquare${first ? '' : ' at the bottom'}.`
        : `Foursquare found nothing more for “${q}”.`;
      render();
    } catch {
      if (input.value.trim() === q) { steps.set('fsq', 'failed'); unavailable(); }
    } finally {
      moreButton.disabled = false;
      moreButton.textContent = `Search Foursquare for “${input.value.trim()}”`;
    }
  };
  moreButton.addEventListener('click', () => {
    clearTimeout(typingTimer);
    runFallback(input.value.trim(), { extend: true });
  });
  const fallbackAfterTyping = () => {
    clearTimeout(typingTimer);
    const q = input.value.trim();
    if (found || nearbyLoading || !fallbackReady(q) || nearbyMatching(q).length) return;
    typingTimer = setTimeout(() => {
      if (input.value.trim() === q && !found) runFallback(q);
    }, TYPING_PAUSE);
  };

  const render = () => {
    const q = input.value.trim();
    if (found && foundFor !== q) found = null;
    const matching = nearbyMatching(q);
    shown = found || matching.slice(0, 60);
    // Your journal's address for a place in it.
    const mineAt = (p) => (p.mine?.address && nameKey(p.name) === nameKey(p.mine.name)
      ? [p.mine.address, p.mine.city, p.mine.state].filter(Boolean).join(', ') : '');
    list.innerHTML = shown.map((p, i) => `
      <li${p.mine ? ' class="in-journal"' : ''}><button type="button" data-place="${i}">
        <span class="place-text"><strong>${esc(p.name)}</strong><small>${esc(mineAt(p) || p.address || p.display || p.kind)}</small>${
          p.mine ? `<span class="journal-note">✓ ${esc(journalNote(p.mine))}</span>` : ''}</span>
        <span class="place-dist muted">${p.distance === undefined ? '' : esc(formatDistance(p.distance))}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>${p.source === 'foursquare' ? `<a class="fsq-link" href="${esc(foursquareURL(p.id.slice(4)))}" target="_blank" rel="noopener">View on Foursquare</a>` : ''}</li>`).join('');
    status.textContent = found
      ? (found.length ? foundNote : `Nothing found for “${q}”.${q.includes(',') ? '' : ` If it’s not near you, add the town after a comma: “${q}, town”.`}`)
      : q
        ? `${matching.length ? '' : 'No match nearby. '}Press Search to look everywhere for “${q}”.`
        : nearbyNote;
    moreButton.hidden = !fallbackReady(q) || foursquareFor === q;
    moreButton.textContent = `Search Foursquare for “${q}”`;
    // Credit for the places shown (OpenStreetMap's licence and Foursquare's terms ask for it).
    const fromOSM = shown.some((p) => !p.id.startsWith('journal:') && p.source !== 'foursquare');
    const fromFoursquare = shown.some((p) => p.source === 'foursquare');
    $('#placeCredit').innerHTML = [
      fromOSM ? `Places © <a href="${OSM_COPYRIGHT}" target="_blank" rel="noopener">OpenStreetMap contributors</a>` : '',
    ].filter(Boolean).join(' · ') + (fromFoursquare ? POWERED_BY_FOURSQUARE : '');
  };

  const loadNearby = async () => {
    try {
      await findNearby();
    } finally {
      nearbyLoading = false;
      fallbackAfterTyping();
    }
  };

  // Search can't be reached: say so, and on a check-in offer to keep it for later.
  const unavailable = (text = 'Search is not available right now.') => {
    status.textContent = checkingIn ? `${text} Save the check-in for later, or add a custom location below.` : text;
    if (checkingIn) offerOfflineSave();
  };
  $('#saveOfflineBtn')?.addEventListener('click', (e) => saveOfflineCheckIn(input.value, e.currentTarget));

  const findNearby = async () => {
    if (!navigator.onLine) {
      for (const id of ['loc', 'nearby', 'search']) steps.set(id, 'skipped', 'offline');
      nearbyNote = checkingIn ? 'You are offline. Save the check-in for later, or add a custom location below.' : 'You are offline. Add a custom location below.';
      if (checkingIn) offerOfflineSave();
      return render();
    }
    nearbyNote = at ? 'Finding places around where you were…' : 'Finding places near you…';
    render();
    steps.set('loc', at ? 'done' : 'active', at ? 'saved' : '');
    const here = at || await locate();
    position = here;
    if (!here) {
      steps.set('loc', 'failed', locate.denied ? 'not allowed' : '');
      steps.set('nearby', 'skipped');
      nearbyNote = locate.denied
        ? 'Allow location access to see places near you, or search by name.'
        : 'Your location is not available. Search by name instead.';
      return render();
    }
    steps.set('loc', 'done', at ? 'saved' : '');
    steps.set('nearby', 'active');
    try {
      // Overpass and Nominatim at once (placesNear); Nominatim's places first,
      // since they come with the town.
      const got = await placesNear(here, {
        meters: WIDER_RADIUS,
        only: 'nearby',
        size: 0.03,
        onSoFar: (sofar) => { nearby = withoutDuplicates(sofar); nearbyNote = ''; render(); },
        onBackup: (n, of) => steps.set('nearby', 'active', of ? `backup ${n}/${of}` : 'backup'),
      });
      nearby = closestFirst(withoutDuplicates([...got.nominatim, ...(got.overpass || [])]));
      steps.set('nearby', 'done', got.overpass ? nearby.length : `${nearby.length} by backup`);
      nearbyNote = nearby.length ? '' : 'No places found nearby. Search by name instead.';
    } catch {
      steps.set('nearby', 'failed');
      nearbyNote = 'Places nearby are not available right now. Search by name instead.';
      if (checkingIn) offerOfflineSave();
    }
    render();
  };

  $('#placeSearch').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    if (!navigator.onLine) return unavailable('You are offline.');
    clearTimeout(typingTimer);
    status.textContent = 'Searching…';
    stepsFor = q;
    steps.set('search', 'active');
    foursquareIdle();
    try {
      const results = await searchPlaces(q, at || undefined, { anywhere: anywhere(), onWider: () => steps.set('search', 'active', 'anywhere') });
      if (input.value.trim() !== q) return;
      steps.set('search', 'done', results.length);
      // The journal's matches and the results together, closest first (a
      // place you've been 13 miles away doesn't go above the one you're at).
      const both = listed(closestFirst(withoutDuplicates([...nearbyMatching(q), ...results])));
      if (!both.length && fallbackReady(q)) return runFallback(q);
      found = both;
      foundFor = q;
      foundNote = '';
      foursquareFor = '';
      render();
      // Only streets or towns by that name: ask Foursquare for the restaurant too.
      if (!both.some((p) => p.venue || p.mine) && fallbackReady(q)) runFallback(q, { extend: true });
      else if (fallbackReady(q)) steps.set('fsq', 'skipped', 'not needed');
    } catch {
      if (input.value.trim() === q) steps.set('search', 'failed');
      if (fallbackReady(q)) return runFallback(q);
      unavailable();
    }
  });
  input.addEventListener('input', () => {
    if (stepsFor && input.value.trim() !== stepsFor) {
      stepsFor = '';
      steps.set('search', navigator.onLine ? 'pending' : 'skipped', navigator.onLine ? '' : 'offline');
      foursquareIdle();
    }
    render();
    fallbackAfterTyping();
  });

  const showForm = () => {
    form.dispatchEvent(new Event('placefilled'));
    picker.hidden = true;
    form.hidden = false;
    $('#saveBtn').hidden = false;
    $('#addressNote').hidden = true;
    addressFor = null;
    window.scrollTo(0, 0);
  };

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    const p = shown[Number(b.dataset.place)];
    if (p.mine) askAboutDuplicate(p);
    else useNewPlace(p);
  });

  const useNewPlace = (p) => {
    for (const key of ['name', 'type', 'cuisine', 'address', 'city', 'state', 'country', 'website', 'phone', 'lat', 'lon', 'countryCode', 'foursquareId']) {
      const value = key === 'address' && p.street !== undefined ? p.street
        : key === 'foursquareId' ? (p.source === 'foursquare' ? p.id.slice(4) : '') : p[key];
      form[key].value = value === undefined || value === null || Number.isNaN(value) ? '' : value;
    }
    onFill();
    showForm();
    if ((!p.street || !p.city) && Number.isFinite(p.lat) && Number.isFinite(p.lon)) fillAddress(p);
  };

  // Some places (from Foursquare) have a location but no address: look the
  // address up from the location, and fill in only fields that are still empty.
  let addressFor = null;
  const fillAddress = async (p) => {
    if (!navigator.onLine) return;
    const note = $('#addressNote');
    addressFor = p;
    note.textContent = 'Looking up the address…';
    note.hidden = false;
    let found = null;
    try { found = await addressAt(p); } catch {}
    if (addressFor !== p || form.hidden) return;
    if (found) {
      for (const [field, value] of [['address', found.street], ['city', found.city], ['state', found.state], ['country', found.country], ['countryCode', found.countryCode]]) {
        if (value && !form[field].value.trim()) form[field].value = value;
      }
    }
    note.innerHTML = found?.street
      ? `Address from the location, © <a href="${OSM_COPYRIGHT}" target="_blank" rel="noopener">OpenStreetMap contributors</a>. Check that it is right.`
      : 'No address found for this location.';
  };

  // A place already in the journal: add a visit to it, or make a new restaurant anyway.
  const askAboutDuplicate = (p) => {
    const r = p.mine;
    const last = lastVisit(r);
    const message = last
      ? `You last visited ${esc(r.name)} on ${esc(formatDate(last))}.`
      : r.toTry
        ? `${esc(r.name)} is already on your to-try list.`
        : `You added ${esc(r.name)} on ${esc(formatDate(r.created))}.`;
    openSheet(`
      <div class="choice">
        <h2>Already in your journal</h2>
        <p>${message}</p>
        <button type="button" class="btn primary" id="dupVisit">Add visit to ${esc(r.name)}</button>
        <button type="button" class="btn" id="dupNew">Create new place</button>
        <button type="button" class="btn" data-close>Cancel</button>
      </div>`, (dlg) => {
      $('#dupVisit', dlg).addEventListener('click', () => {
        pendingVisit = { path: r.path, ...visit };
        location.replace(link(r.path));
      });
      $('#dupNew', dlg).addEventListener('click', () => {
        closeSheet();
        useNewPlace(p);
      });
    });
  };

  $('#customPlace').addEventListener('click', () => {
    for (const key of ['type', 'cuisine', 'address', 'city', 'state', 'country', 'website', 'phone', 'lat', 'lon', 'countryCode', 'foursquareId']) form[key].value = '';
    onFill();
    form.name.value = input.value.trim();
    showForm();
    form.name.focus();
  });

  $('#backToSearch').addEventListener('click', () => {
    form.hidden = true;
    $('#saveBtn').hidden = true;
    picker.hidden = false;
    input.focus();
  });

  loadNearby();
  if (query) {
    input.value = query;
    $('#placeSearch').requestSubmit();
  }
}

// --- settings ---

function formatBytes(n) {
  if (n === null) return '?';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function releaseLine() {
  const release = self.BITE_STAMPED_RELEASE;
  if (!release) return APP_NAME;
  return `${APP_NAME} version ${release.version} · released ${formatDate(release.date, 'long')}`;
}

// Light, dark or the device's setting (js/theme.js applies it).
const appearance = self.BITE_STAMPED_APPEARANCE || { get: () => 'auto', set() {} };
const APPEARANCES = [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Follow device']];

// Settings: one collapsible section per thing, closed to its name and a
// status line; the explanations sit behind each section's "?" (a pop-over).
// Which sections are open is kept while the app runs.
const openSettings = new Set();
const settingSummary = (title, status, busy = false) => `<summary><span class="set-title">${esc(title)}</span><span class="set-status${busy ? ' sync-line busy' : ''}">${esc(status)}</span></summary>`;
const helpPop = (key, title, html) => `
  <button type="button" class="help-btn" popovertarget="help-${key}" aria-label="About ${esc(title)}">?</button>
  <div class="help-pop" id="help-${key}" popover role="dialog" aria-label="${esc(title)}">
    <h2>${esc(title)}</h2>${html}
    <button type="button" class="btn help-done" popovertarget="help-${key}" popovertargetaction="hide">Done</button>
  </div>`;
// The inside of a section: its help (if any), then its body.
const settingInside = (key, title, status, body, help = '', busy = false) =>
  `${settingSummary(title, status, busy)}<div class="setting-body">${help ? helpPop(key, title, help) : ''}${body}</div>`;
const settingSection = (key, title, status, body, help = '') =>
  `<details class="setting${help ? ' has-help' : ''}" data-setting="${key}"${openSettings.has(key) ? ' open' : ''}>${settingInside(key, title, status, body, help)}</details>`;
const setStatus = (key, text) => { const s = $(`[data-setting="${key}"] .set-status`); if (s) s.textContent = text; };
const labelOf = (choices, value) => choices.find(([v]) => v === value)?.[1] || '';
const searchStatus = () => `${sync.state.fallbackSearch ? 'OpenStreetMap, Foursquare' : 'OpenStreetMap'} · steps ${showSearchSteps.get() ? 'shown' : 'hidden'}`;
// Browsers without pop-overs (before Safari 17): the help shows in place instead.
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('.help-btn, .help-done');
  if (!b || 'popover' in HTMLElement.prototype) return;
  document.getElementById(b.getAttribute('popovertarget'))?.classList.toggle('shown');
});

async function renderSettings() {
  setTitle('Settings');
  const all = repo.all();
  const visits = all.reduce((n, r) => n + r.visits.length, 0);
  const photos = all.reduce((n, r) => n + r.photos.length + r.dishes.filter((m) => m.image).length, 0);
  const est = await repo.storageEstimate();
  const count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

  main.innerHTML = `
    <header class="bar">
      <span class="icon-btn"></span><h1 class="center">Settings</h1><span class="icon-btn"></span>
    </header>
    <div class="settings">
    ${settingSection('data', 'Your data', `${count(all.length, 'place')} · ${formatBytes(est.usage)}`, `
      <p>${count(all.length, 'place')}, ${count(visits, 'visit')}, ${count(photos, 'image')} · ${formatBytes(est.usage)} used on this device.</p>
      ${est.persisted ? '' : '<p class="muted small">The browser may clear this data if the device runs low on space. Add the app to your Home Screen and export a backup now and then.</p>'}
      <div class="stack">
        ${est.persisted ? '' : '<button class="btn" id="persist">Ask to keep data permanently</button>'}
        <a class="btn" href="#/duplicates">Find duplicate places</a>
      </div>`, `
      <p>${est.persisted
        ? 'Storage is marked as persistent, so the browser will not clear it to free space.'
        : 'Storage is not marked as persistent: the browser may clear it if the device runs low on space. Installing the app (Add to Home Screen) usually lets it be kept.'}</p>
      <p><strong>Find duplicate places</strong> lists places that look like the same one twice, to merge them or mark them as different.</p>`)}
    ${settingSection('appearance', 'Appearance', labelOf(APPEARANCES, appearance.get()), `
      <div class="segmented" role="group" aria-label="Appearance">${APPEARANCES.map(([mode, label]) => `
        <button type="button" data-appearance="${mode}" aria-pressed="${appearance.get() === mode}">${label}</button>`).join('')}
      </div>`, '<p>Light, dark, or as the device is set. On this device only.</p>')}
    ${settingSection('dayOrder', 'Timeline calendar', `A day’s visits: ${labelOf(DAY_ORDERS, dayOrder.get()).toLowerCase()}`, `
      <div class="segmented" role="group" aria-label="Order of a day’s visits">${DAY_ORDERS.map(([order, label]) => `
        <button type="button" data-day-order="${order}" aria-pressed="${dayOrder.get() === order}">${label}</button>`).join('')}
      </div>`, '<p>The order of the visits listed under the month for the day you pick in the Timeline’s calendar. On this device only.</p>')}
    <details class="setting has-help" data-setting="sync" id="syncSection"${openSettings.has('sync') ? ' open' : ''}></details>
    <details class="setting has-help" data-setting="calendar" id="calendarSection"${openSettings.has('calendar') ? ' open' : ''} hidden></details>
    ${settingSection('backup', 'Backup and files', 'Markdown and images, as a ZIP', `
      <div class="stack">
        <button class="btn" id="export">Export ZIP</button>
        <label class="btn file-btn">Import ZIP<input type="file" id="import" accept=".zip,application/zip"></label>
      </div>`, '<p>Export saves everything as a ZIP: one Markdown file with a YAML header per place, plus the images. Edit the files anywhere (Obsidian works well) and import them again; files with the same name are replaced, everything else is kept.</p>')}
    ${settingSection('search', 'Place search and maps', searchStatus(), `
      <label class="check"><input type="checkbox" id="showSteps"${showSearchSteps.get() ? ' checked' : ''}> Show the search steps</label>`, `
      <p><strong>Search steps:</strong> a line at the bottom of the Check in and New place screens: which searches are done (✓), running (●), still to come (○), skipped (–) or failed (✕). On this device only.</p>
      <p>When you add a place or check in, your rough location (if you allow it) goes to OpenStreetMap’s Nominatim and Overpass services to list places nearby, and any text you search for goes to Nominatim. The map view loads its map images from OpenStreetMap, which shows them the area you look at. Sorting by “Nearest” uses your location on this device only.</p>
      <p id="fallbackNote"${sync.state.fallbackSearch ? '' : ' hidden'}>When OpenStreetMap has nothing for what you typed, the search text and your rough location (to about 100 m) go through this app’s server to Foursquare, which searches its own list of places.</p>`)}
    ${settingSection('wipe', 'Start over', 'Remove the data on this device', `
      <button class="text-btn danger" id="wipe">Remove all data from this device</button>`, '<p>Removes all places and photos from this device only. When you are signed in, they download again from the server; nothing is deleted there. Changes not yet synced are lost.</p>')}
    </div>
    <p class="muted small app-version">${esc(releaseLine())}</p>`;
  for (const d of $$('details.setting')) {
    d.addEventListener('toggle', () => { if (d.open) openSettings.add(d.dataset.setting); else openSettings.delete(d.dataset.setting); });
  }

  renderSyncSection();
  renderCalendarSection();

  for (const b of $$('[data-appearance]')) b.addEventListener('click', () => {
    appearance.set(b.dataset.appearance);
    for (const o of $$('[data-appearance]')) o.setAttribute('aria-pressed', String(o === b));
    setStatus('appearance', labelOf(APPEARANCES, b.dataset.appearance));
  });
  $('#showSteps').addEventListener('change', (e) => { showSearchSteps.set(e.target.checked); setStatus('search', searchStatus()); });
  for (const b of $$('[data-day-order]')) b.addEventListener('click', () => {
    dayOrder.set(b.dataset.dayOrder);
    for (const o of $$('[data-day-order]')) o.setAttribute('aria-pressed', String(o === b));
    setStatus('dayOrder', `A day’s visits: ${labelOf(DAY_ORDERS, b.dataset.dayOrder).toLowerCase()}`);
  });
  $('#persist')?.addEventListener('click', async () => {
    const ok = await repo.requestPersistence();
    toast(ok ? 'Data will be kept' : 'The browser said no (installing the app usually helps)');
    renderSettings();
  });
  $('#export').addEventListener('click', async () => {
    const blob = await repo.exportZip();
    const name = `bite-stamped-${today()}.zip`;
    const file = new File([blob], name, { type: 'application/zip' });
    if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  });
  $('#import').addEventListener('change', async (e) => {
    const [file] = e.target.files;
    if (!file) return;
    try {
      const n = await repo.importZip(file);
      toast(`Imported ${n} place${n === 1 ? '' : 's'}`);
      renderSettings();
    } catch (err) {
      alert(`Could not import: ${err.message}`);
    }
  });
  $('#wipe').addEventListener('click', async () => {
    const warning = sync.state.email
      ? 'This removes every place and photo from this device; they download again from the server. Changes not yet synced are lost. Type REMOVE to confirm.'
      : 'You are not signed in to sync, so this deletes every place and photo for good. Type REMOVE to confirm.';
    if (prompt(warning) !== 'REMOVE') return;
    await repo.deleteEverything();
    toast('Removed from this device');
    location.hash = '#/';
    sync.sync();
  });
}

// --- sync ---

// The app may live below a path (e.g. /bites/); the API sits next to index.html.
const apiBase = new URL('.', location.href).pathname.replace(/\/$/, '');

const sync = createSync({
  store,
  base: apiBase,
  onRemoteChange: () => refreshAfterRemoteChange(),
  onState: () => {
    updateTabs();
    // Never redraw the sign-in form while someone may be typing in it; once
    // the code is accepted, the signed-in view (with the sync) replaces it.
    if ($('#syncSection') && (!$('#signIn') || sync.state.email)) renderSyncSection();
    if ($('#calendarSection') && $('#calendarSection').dataset.email !== (sync.state.email || '')) renderCalendarSection();
    // The server says whether it offers the fallback search after Settings is drawn.
    if ($('#fallbackNote')) { $('#fallbackNote').hidden = !sync.state.fallbackSearch; setStatus('search', searchStatus()); }
  },
});

function timeAgo(iso) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return formatDate(iso.slice(0, 10));
}

// The visits as a calendar feed (server/calendar.js): a private link that
// calendar apps subscribe to. Only for a signed-in account, since the feed
// comes from the server's copy.
async function renderCalendarSection(link) {
  const section = $('#calendarSection');
  if (!section) return;
  const email = sync.state.email || '';
  section.dataset.email = email;
  section.hidden = !email;
  if (!email) return;
  const help = `<p>Your visits as a calendar to subscribe to in Apple Calendar, Google Calendar or Outlook. It updates on its own; calendar apps check for changes every few hours.</p>
    <p>Anyone with the link can see your visits without signing in. If it gets out, make a new link: the old one then stops working, and so do calendars subscribed to it. Turning it off stops it altogether.</p>`;
  const draw = (status, body) => { section.innerHTML = settingInside('calendar', 'Calendar', status, body, help); };
  if (link === undefined) {
    draw('Loading…', '<p class="muted small">Loading…</p>');
    try {
      link = (await sync.calendar()).url;
    } catch {
      if (section.dataset.email === email) draw('Needs a connection', '<p class="muted small">The calendar link needs a connection to the server.</p>');
      return;
    }
    if (section.dataset.email !== email || !section.isConnected) return;
  }
  const change = async (method, question) => {
    if (question && !confirm(question)) return;
    try {
      renderCalendarSection((await sync.calendar(method)).url);
    } catch (e) {
      toast(`Could not change the calendar link: ${e.message}`);
    }
  };
  if (!link) {
    draw('Off', '<div class="stack"><button class="btn" id="makeFeed">Create calendar link</button></div>');
    $('#makeFeed', section).addEventListener('click', () => change('POST'));
    return;
  }
  const webcal = link.replace(/^https?:/, 'webcal:');
  draw(link, `
    <input type="text" class="feed-url" id="feedURL" readonly value="${esc(link)}" aria-label="Calendar link">
    <div class="stack">
      <a class="btn" href="${esc(webcal)}">Add to Calendar</a>
      <a class="btn" href="https://calendar.google.com/calendar/render?cid=${esc(encodeURIComponent(webcal))}" target="_blank" rel="noopener">Add to Google Calendar</a>
      <button class="btn" id="copyFeed">Copy link</button>
    </div>
    <div class="row">
      <button class="text-btn" id="newFeed">Make a new link</button>
      <button class="text-btn danger" id="stopFeed">Turn off</button>
    </div>`);
  $('#feedURL', section).addEventListener('focus', (e) => e.target.select());
  $('#copyFeed', section).addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast('Calendar link copied');
    } catch {
      $('#feedURL', section).select();
      toast('Could not copy; the link is selected');
    }
  });
  $('#newFeed', section).addEventListener('click', () => change('POST', 'Make a new calendar link? Calendars subscribed to the old link stop updating.'));
  $('#stopFeed', section).addEventListener('click', () => change('DELETE', 'Turn off the calendar link? Calendars subscribed to it stop updating.'));
}

function renderSyncSection() {
  const section = $('#syncSection');
  if (!section) return;
  const { email, status, lastSync, pending, error, phase, progress } = sync.state;

  if (email) {
    const first = !lastSync; // the first sync on this device: the whole journal comes down
    const syncing = status === 'syncing' && (
      phase === 'upload' ? `Uploading changes… ${pending} left.`
      : phase === 'download' && progress ? (progress.total
        ? `Downloading ${first ? 'your journal' : 'changes'}… ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}.`
        : `Downloading ${first ? 'your journal' : 'changes'}… ${progress.done.toLocaleString()} so far.`)
      : first ? 'Signed in. Getting your journal from the server…' : 'Syncing…');
    const line = syncing ? syncing
      : status === 'offline' ? `Offline. ${pending ? `${pending} change${pending === 1 ? '' : 's'} will sync when you are back online.` : 'Changes sync when you are back online.'}`
      : status === 'error' ? `Last sync failed: ${error}`
      : pending ? `${pending} change${pending === 1 ? '' : 's'} waiting.` : `Up to date. Last synced ${timeAgo(lastSync)}.`;
    // Closed: the account and, in short, where sync stands.
    const brief = syncing ? syncing.replace(/\.$/, '')
      : status === 'offline' ? (pending ? `Offline · ${pending} waiting` : 'Offline')
      : status === 'error' ? 'Last sync failed'
      : pending ? `${pending} change${pending === 1 ? '' : 's'} waiting` : `Last synced ${timeAgo(lastSync)}`;
    section.innerHTML = settingInside('sync', 'Sync', `${email} · ${brief}`, `
      <p>Signed in as <strong>${esc(email)}</strong></p>
      <p class="small sync-line${status === 'syncing' ? ' busy' : ' muted'}" role="status">${esc(line)}</p>
      ${status === 'syncing' && phase === 'download' && progress?.total
        ? `<progress class="sync-progress" max="${progress.total}" value="${progress.done}" aria-label="Sync progress"></progress>` : ''}
      ${status === 'syncing' && first ? '<p class="muted small">The first sync brings your whole journal to this device; with many places and photos it takes a moment. You can use the app meanwhile.</p>' : ''}
      <div class="row">
        <button class="btn" id="syncNow"${status === 'syncing' ? ' disabled' : ''}>Sync now</button>
        <button class="text-btn" id="signOut">Sign out</button>
      </div>`, '<p>Everything you change here is saved on this device first and synced to your other devices and the server backup whenever there is a connection: after each change, when the app opens and every few minutes. <strong>Sync now</strong> runs one straight away.</p>', status === 'syncing');
    $('#syncNow', section).addEventListener('click', () => sync.sync());
    $('#signOut', section).addEventListener('click', async () => {
      if (pending && !confirm(`${pending} change${pending === 1 ? ' has' : 's have'} not synced yet. They stay on this device and sync after you sign in again. Sign out?`)) return;
      await sync.signOut();
    });
    return;
  }

  section.innerHTML = settingInside('sync', 'Sync', 'Not signed in', `
    <form id="signIn" class="sign-in" data-step="email">
      <label>Email <input type="email" name="email" autocomplete="email" inputmode="email" required></label>
      <label class="code" hidden>Code from the email <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7"></label>
      <p class="muted small hint" hidden></p>
      <div class="row">
        <button class="btn" type="submit">Send code</button>
        <button class="text-btn" type="button" id="restart" hidden>Use another address</button>
      </div>
    </form>`, '<p>Sign in to keep your journal in sync across devices and backed up on the server. A code comes by email; there is no password. The app keeps working offline either way.</p>');
  const form = $('#signIn', section);
  const step = (name) => {
    form.dataset.step = name;
    $('.code', form).hidden = name !== 'code';
    form.code.required = name === 'code';
    form.email.readOnly = name === 'code';
    $('#restart', form).hidden = name !== 'code';
    $('button[type="submit"]', form).textContent = name === 'code' ? 'Sign in' : 'Send code';
  };
  const hint = (text) => { $('.hint', form).hidden = !text; $('.hint', form).textContent = text; };
  $('#restart', form).addEventListener('click', () => { step('email'); hint(''); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!navigator.onLine) return hint('You are offline. Signing in needs a connection.');
    form.dataset.busy = '1';
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    button.classList.add('busy');
    button.textContent = form.dataset.step === 'email' ? 'Sending code…' : 'Signing in…';
    try {
      if (form.dataset.step === 'email') {
        await sync.sendCode(form.email.value);
        step('code');
        hint('If this address may use the app, a 6-digit code is on its way. It is valid for 10 minutes.');
        form.code.focus();
      } else {
        // The view switches to "signed in" (with the sync's progress) as soon
        // as the code is accepted; this returns once the first sync is done.
        await sync.verify(form.email.value, form.code.value, navigator.userAgent.slice(0, 100));
        delete form.dataset.busy;
        toast(sync.state.status === 'idle' ? 'Signed in. Your journal is up to date.' : 'Signed in.');
        renderSyncSection();
        return;
      }
    } catch (err) {
      hint(err.message);
    } finally {
      button.disabled = false;
      button.classList.remove('busy');
      if (button.textContent.endsWith('…')) button.textContent = form.dataset.step === 'code' ? 'Sign in' : 'Send code';
      delete form.dataset.busy;
    }
  });
}

// Shows changes from other devices, unless the user is in the middle of
// something (a form or a sheet); then they appear on the next navigation.
let staleView = false;
let keepDrawn = false; // redraw lists as far as they were drawn
async function refreshAfterRemoteChange() {
  await repo.loadAll();
  const onMap = listState.view === 'map' && /^#\/(totry|visited)$/.test(location.hash || '#/');
  const editing = sheet.open || onMap || /^#\/(new|edit\/|settings|checkin)/.test(location.hash);
  if (editing) { staleView = true; return; }
  const y = window.scrollY;
  keepDrawn = true;
  try { render(); } finally { keepDrawn = false; }
  window.scrollTo(0, y);
}

let syncTimer;
store.onLocalChange(() => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync.sync(), 1500);
});
window.addEventListener('online', () => sync.sync());
window.addEventListener('offline', () => sync.sync());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync.sync(); });
setInterval(() => { if (document.visibilityState === 'visible') sync.sync(); }, 5 * 60_000);

// --- duplicates (Settings → Find duplicate places) ---
// Pairs that look like the same place twice (duplicates.js), to merge or to
// mark as not the same. "Not the same" is remembered on this device.

const NOT_SAME = 'notDuplicates';

async function renderDuplicates() {
  setTitle('Duplicate places');
  const notSame = new Set(await store.getMeta(NOT_SAME) || []);
  const pairs = findDuplicates(repo.all(), notSame);
  const meters = (m) => (m === null ? '' : m < 1000 ? `${m} m apart` : `${(m / 1609.34).toFixed(1)} miles apart`);
  const summary = (r) => {
    const last = lastVisit(r);
    return r.toTry && !r.visits.length ? 'On your to-try list'
      : `${r.visits.length} visit${r.visits.length === 1 ? '' : 's'}${last ? ` · last ${formatDate(last.slice(0, 10))}` : ''}`;
  };
  const placeRow = (r) => `
    <a class="dup-place" href="${link(r.path)}">
      <strong>${esc(r.name)}</strong>
      <small>${esc([r.address, r.city].filter(Boolean).join(', ') || 'No address')}${r.type ? ` · ${esc(r.type)}` : ''}</small>
      <small>${esc(summary(r))}</small>
    </a>`;

  main.innerHTML = `
    <header class="bar">
      <a class="icon-btn" href="#/settings" aria-label="Back to Settings"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>
      <h1 class="center">Duplicate places</h1><span class="icon-btn"></span>
    </header>
    <p class="muted small">${pairs.length
      ? `${pairs.length} pair${pairs.length === 1 ? '' : 's'} of places that may be the same place: the same address, or the same or a similar name close by. Merge them into one, or say they are not the same.`
      : 'No places look like the same place twice.'}${notSame.size ? ` ${notSame.size} pair${notSame.size === 1 ? '' : 's'} you marked as not the same ${notSame.size === 1 ? 'is' : 'are'} left out. <button type="button" class="text-btn" id="showAll">Show them again</button>` : ''}</p>
    <ul class="dup-list">${pairs.map((p, i) => `
      <li class="dup-pair">
        <p class="dup-why">${esc([...p.reasons, meters(p.meters)].filter(Boolean).join(' · '))}</p>
        ${placeRow(p.a)}${placeRow(p.b)}
        <div class="dup-actions">
          <button type="button" class="btn" data-not-same="${i}">Not the same</button>
          <button type="button" class="btn primary" data-merge="${i}">Merge…</button>
        </div>
      </li>`).join('')}
    </ul>`;

  $('#showAll')?.addEventListener('click', async () => {
    await store.setMeta(NOT_SAME, []);
    renderDuplicates();
  });
  for (const b of $$('[data-not-same]')) b.addEventListener('click', async () => {
    const p = pairs[Number(b.dataset.notSame)];
    notSame.add(pairKey(p.a, p.b));
    await store.setMeta(NOT_SAME, [...notSame]);
    toast('Marked as not the same');
    renderDuplicates();
  });
  for (const b of $$('[data-merge]')) b.addEventListener('click', () => openMerge(pairs[Number(b.dataset.merge)]));

  // Which place's name and details to keep; the one with more visits first.
  function openMerge({ a, b }) {
    const [first, second] = b.visits.length > a.visits.length ? [b, a] : [a, b];
    const option = (r, checked) => `
      <label class="merge-option">
        <input type="radio" name="keep" value="${esc(r.path)}"${checked ? ' checked' : ''}>
        <span><strong>${esc(r.name)}</strong><small>${esc([r.address, r.city, r.state].filter(Boolean).join(', '))}</small><small>${esc(summary(r))}</small></span>
      </label>`;
    openSheet(`
      <form method="dialog" class="sheet-form">
        <header class="sheet-head"><span></span><h2>Merge</h2><button type="button" class="icon-btn" data-close aria-label="Close without merging">${ICONS.close}</button></header>
        <p class="small">Keep the name and details of:</p>
        ${option(first, true)}${option(second, false)}
        <p class="muted small">The other place is deleted. Its visits, dishes, photos, tags and notes move to the one you keep, and details that one lacks (phone, website…) are filled in from it. The same visit is kept only once.</p>
        <div class="sheet-actions"><button class="btn primary" value="merge">Merge</button></div>
      </form>`, (dlg) => {
      $('form', dlg).addEventListener('submit', async (e) => {
        e.preventDefault();
        const button = $('.sheet-actions .btn', dlg);
        button.disabled = true;
        button.textContent = 'Merging…';
        const keepPath = $('input[name="keep"]:checked', dlg).value;
        const [keep, other] = keepPath === a.path ? [a, b] : [b, a];
        const merged = await repo.merge(repo.get(keep.path) || keep, repo.get(other.path) || other);
        closeSheet();
        toast(`Merged into ${merged.name}`);
        renderDuplicates();
      });
    });
  }
}

function notFound() {
  main.innerHTML = `<header class="bar"><a class="icon-btn" href="#/" aria-label="Back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a></header>
    <p class="empty">This place does not exist (any more).</p>`;
}

// --- router ---

// An offline check-in to finish (from the Timeline's list).
async function renderResume(params) {
  const hash = location.hash;
  const item = await offline.get(params.get('offline'));
  if (location.hash !== hash) return;
  if (!item) { toast('That offline check-in is already done.'); location.replace('#/'); return; }
  renderEdit(null, params, item);
}

function route() {
  if (sheet.open) closeSheet();
  if (staleView) { staleView = false; repo.loadAll().then(render); window.scrollTo(0, 0); return; }
  window.scrollTo(0, 0);
  render();
}

// The bottom bar shows on the four top-level screens only.
function updateTabs() {
  const screen = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  const current = { '': 'timeline', visited: 'visited', totry: 'totry', settings: 'settings' }[screen];
  const tabs = document.getElementById('tabs');
  tabs.hidden = !current;
  document.body.classList.toggle('with-tabs', !!current);
  for (const a of tabs.querySelectorAll('[data-tab]')) {
    if (a.dataset.tab === current) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const { status, email, pending } = sync.state;
  const problem = email && (status === 'error' || pending);
  tabs.querySelector('[data-tab="settings"]').classList.toggle('alert', !!problem);
}

function render() {
  updateTabs();
  const [pathPart, query = ''] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const parts = pathPart.split('/').filter(Boolean);
  if (parts[0] === 'r' && parts[1]) return renderDetail(decodeURIComponent(parts[1]));
  if (parts[0] === 'edit' && parts[1]) return renderEdit(decodeURIComponent(parts[1]), params);
  if (parts[0] === 'new' && params.get('offline')) return renderResume(params);
  if (parts[0] === 'new') return renderEdit(null, params);
  if (parts[0] === 'checkin') return renderCheckIn();
  if (parts[0] === 'settings') return renderSettings();
  if (parts[0] === 'duplicates') return renderDuplicates();
  if (parts[0] === 'totry') return renderList('totry');
  if (parts[0] === 'visited') return renderList('visited');
  return renderList('timeline');
}

// --- app updates ---
// A new version installs in the background (sw.js) and takes over at once;
// the page then reloads into it, but only on the list or a restaurant page
// with nothing open, so no edit is lost. Otherwise it waits for the next
// change of screen.

let updateReady = false;
const UPDATED_FLAG = 'bite-stamped-updated';

function safeToReload() {
  const screen = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return (['', 'visited', 'totry', 'r'].includes(screen)) && !sheet.open;
}

function reloadIfUpdated() {
  if (!updateReady || !safeToReload()) return false;
  try { sessionStorage.setItem(UPDATED_FLAG, '1'); } catch {}
  location.reload();
  return true;
}

function watchForUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install, not an update
    updateReady = true;
    reloadIfUpdated();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      // Installed apps resume without a page load, so look for updates then too.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    })
    .catch((e) => console.warn('Service worker:', e));
  sheet.addEventListener('close', () => setTimeout(reloadIfUpdated));
  try {
    if (sessionStorage.getItem(UPDATED_FLAG)) {
      sessionStorage.removeItem(UPDATED_FLAG);
      toast(`${APP_NAME} was updated`);
    }
  } catch {}
}

window.addEventListener('hashchange', () => {
  if (!reloadIfUpdated()) route();
});

(async () => {
  await repo.loadAll();
  route();
  watchForUpdates();
  await sync.init();
  // Restaurant files from before the naming pattern (STATE-city-name) get
  // their new names, after the server's changes are in, so a device that
  // comes second finds them renamed already.
  try { await sync.sync(); } catch {}
  // Not before the server takes files in places/ (a server older than 2.0.0
  // would get the deletions of the old files but refuse the new ones).
  const moved = !sync.state.email || sync.state.placesDir ? await repo.renameAll() : new Map();
  if (moved.size) {
    const [, screen, path] = location.hash.match(/^#\/(r|edit)\/([^?]+)/) || [];
    const next = path && moved.get(decodeURIComponent(path));
    if (next) location.replace(`#/${screen}/${encodeURIComponent(next)}`);
    else if (!sheet.open && !/^#\/(new|edit\/|settings)/.test(location.hash)) render();
  }
})();
