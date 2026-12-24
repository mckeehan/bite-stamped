// A place (restaurant, bar, museum… any venue) is one Markdown file,
// `places/<STATE>-<city>-<name>.md`. Its YAML header holds the details, visits,
// dishes and photos; the body holds free notes. Images live in
// `media/<name>/`, referenced by path from the header. Before 2.0.0 the files
// were in `restaurants/`; the app moves them (repo.js: renameAll).
// (Code still says "restaurant" for a place in many names, often `r`.)
// Pure functions only (no browser APIs), so they run under `node --test`.

import { parseFrontMatter, stringifyFrontMatter } from './yaml.js';

export const PLACE_DIR = 'places/';
export const LEGACY_DIR = 'restaurants/';
export const isPlaceFile = (path) => (path.startsWith(PLACE_DIR) || path.startsWith(LEGACY_DIR)) && path.endsWith('.md');
export const MEDIA_DIR = 'media/';

const str = (v) => (v === null || v === undefined ? '' : String(v));
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const list = (v) => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]);
const rating = (v) => {
  const n = num(v);
  return n === null ? 0 : Math.max(0, Math.min(5, Math.round(n)));
};

// --- file names ---
// places/<STATE>-<city>-<name>.md, e.g. places/TN-newport-debbie-s-drive-inn.md:
// the state as its upper-case two-letter abbreviation, city and name in lower
// case with every run of other characters than a-z and 0-9 replaced by "-".
// Parts that are empty are left out; another restaurant with the same name
// gets -2, -3… at the end.

const US_STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT',
  nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'puerto rico': 'PR', guam: 'GU', 'u.s. virgin islands': 'VI', 'united states virgin islands': 'VI',
  'american samoa': 'AS', 'northern mariana islands': 'MP',
  // Canada
  alberta: 'AB', 'british columbia': 'BC', manitoba: 'MB', 'new brunswick': 'NB', 'newfoundland and labrador': 'NL',
  'nova scotia': 'NS', ontario: 'ON', 'prince edward island': 'PE', quebec: 'QC', québec: 'QC', saskatchewan: 'SK',
  'northwest territories': 'NT', nunavut: 'NU', yukon: 'YT',
};

// Lower case, accents dropped, anything but a-z and 0-9 as "-".
export function fileWord(text) {
  return str(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

// "Tennessee" or "tn" → "TN". A state not in the list (outside the US and
// Canada) is written out in upper case.
export function stateCode(state) {
  const s = str(state).trim();
  if (/^[a-z]{2}$/i.test(s)) return s.toUpperCase();
  return US_STATES[s.toLowerCase()] || fileWord(s).toUpperCase();
}

export function fileBase(r) {
  return [stateCode(r.state), fileWord(r.city), fileWord(r.name)].filter(Boolean).join('-') || 'place';
}

// The path a place should have: its current one if that already follows
// the pattern (in places/), otherwise a free one. Paths count as taken regardless of case
// (the server may keep files on a disk that ignores case).
export function placePath(r, takenPaths) {
  const base = `${PLACE_DIR}${fileBase(r)}`;
  const own = r.path || '';
  if (own === `${base}.md` || (own.startsWith(`${base}-`) && /^-\d+\.md$/.test(own.slice(base.length)))) return own;
  const taken = new Set([...takenPaths].filter((p) => p !== own).map((p) => p.toLowerCase()));
  let path = `${base}.md`;
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base}-${n}.md`;
  return path;
}

export function slugOf(path) {
  return path.replace(/^[^/]+\//, '').replace(/\.md$/, '');
}

export function mediaDir(path) {
  return `${MEDIA_DIR}${slugOf(path)}/`;
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Local date and time to the minute, e.g. 2026-10-12T19:30 (visits).
export function now() {
  const d = new Date();
  return `${today()}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// A moment as local date and time to the second, e.g. 2026-10-12T19:30:05:
// the date & time Obsidian shows and edits as one (no milliseconds or zone).
// `created` and `updated` were UTC with milliseconds before 2.27.0
// (2026-10-12T23:30:05.123Z): those are read in this local form too.
export function stamp(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
// A date as written in a file: one with a zone (Z or +hh:mm) → stamp();
// others (local already, or a date only) as they are.
function localStamp(value) {
  const s = str(value).trim();
  return /T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/i.test(s) ? stamp(s) || s : s;
}

// Kinds of places offered when adding or editing one (any other text works too).
export const PLACE_TYPES = ['Restaurant', 'Fast food', 'Café', 'Bakery', 'Ice cream', 'Bar', 'Pub', 'Brewery', 'Winery',
  'Museum', 'Attraction', 'Park', 'Shop', 'Hotel', 'Other'];

// Places where eating or drinking is the point: they have dishes and a cuisine.
// No type counts as food (journals from before 2.0.0 had only restaurants).
const FOOD_TYPES = /restaurant|food|caf[eé]|coffee|bakery|ice cream|bar\b|pub|brew|winery|diner|deli|bistro|grill|pizz|kitchen|eatery|tea|dessert|bbq|joint|steak|burger|taco|sushi|noodle|ramen|food truck/i;
export function isFoodPlace(r) {
  return !r.type || FOOD_TYPES.test(r.type);
}

// "fast_food" (OpenStreetMap) or "bbq joint" → a type such as "Fast food".
export function typeFromKind(kind) {
  const k = str(kind).replace(/_/g, ' ').trim().toLowerCase();
  if (!k) return '';
  const known = { cafe: 'Café', 'ice cream': 'Ice cream', 'fast food': 'Fast food', biergarten: 'Bar', 'food court': 'Fast food', theme_park: 'Attraction' };
  if (known[k]) return known[k];
  const listed = PLACE_TYPES.find((t) => t.toLowerCase() === k);
  if (listed) return listed;
  if (/restaurant|joint|diner|bistro|grill|steakhouse|pizzeria|eatery|kitchen/.test(k)) return 'Restaurant';
  return k[0].toUpperCase() + k.slice(1);
}

// A symbol (emoji) for a place without a photo, from its type and cuisine or
// category: 🍕 for a pizzeria, ⛽ for a fuel station, 🥾 for a hiking trail.
// The first rule that matches wins, so specific ones come before general ones
// ("dog park" before "park", "parking" before both).
const SYMBOLS = [
  // eating and drinking
  [/pizz/, '🍕'], [/taco|burrito|mexican|tex-mex|latin american/, '🌮'], [/burger/, '🍔'], [/hot dog/, '🌭'],
  [/chicken|wings/, '🍗'], [/bbq|barbecue|smokehouse/, '🍖'], [/steak|butcher/, '🥩'], [/sushi|japanese/, '🍣'],
  [/chinese/, '🥡'], [/ramen|noodle|pho\b|vietnamese|thai|mongolian|korean|asian/, '🍜'], [/indian|curry/, '🍛'],
  [/greek|mediterranean|falafel|meze|middle eastern|gyro/, '🥙'], [/fish/, '🐟'], [/seafood|oyster|crab|lobster|cajun|creole/, '🦞'],
  [/italian|pasta/, '🍝'], [/bagel/, '🥯'], [/breakfast|pancake|waffle|brunch|diner/, '🥞'], [/donut|doughnut/, '🍩'],
  [/ice cream|frozen yogurt|gelato/, '🍦'], [/candy/, '🍬'], [/chocolate/, '🍫'], [/cupcake|dessert|cake/, '🧁'],
  [/bakery|pastry/, '🥐'], [/coffee|caf[eé]|espresso/, '☕'], [/\btea\b/, '🍵'], [/soup/, '🍲'],
  [/sandwich|\bdeli\b/, '🥪'], [/salad|vegan|vegetarian|health food|juice|smoothie/, '🥗'], [/fondue|tapas|buffet|cafeteria/, '🍽️'],
  [/wine/, '🍷'], [/distillery|liquor|whisk/, '🥃'], [/sports bar|\bpub\b|gastropub|brew|beer/, '🍺'],
  [/cocktail|lounge|karaoke|\bbar\b/, '🍸'], [/food truck/, '🚚'], [/fast food/, '🍟'],
  [/farmers market|fruit and vegetable|\bfarm\b|stable/, '🧺'], [/grocery|supermarket|gourmet/, '🛒'],
  // travel and the outdoors
  [/fuel|gas station|truck stop|petrol/, '⛽'], [/car wash/, '🧽'], [/parking/, '🅿️'],
  [/oil change|automotive|car parts|\btires?\b|motorsports|auto repair/, '🔧'], [/campground|rv park|\bcamp/, '🏕️'],
  [/car dealer|rental car|\brv\b|motorhome/, '🚗'], [/bed and breakfast/, '🛏️'], [/hotel|motel|resort|\binn\b|lodg/, '🏨'],
  [/airport|airline/, '✈️'], [/\brail\b|train/, '🚆'], [/\bbus\b/, '🚌'], [/rest area|travel|tourist/, '🧭'],
  [/hiking|\btrail/, '🥾'], [/dog park/, '🐕'], [/national park|provincial park|state park|forest/, '🌲'],
  [/waterfall|river|lake|\bdam\b|hot spring|boat|pier/, '🏞️'], [/beach/, '🏖️'], [/mountain|scenic|lookout|outdoors/, '⛰️'],
  [/garden/, '🌷'], [/park|playground|plaza/, '🌳'],
  // things to see and do
  [/zoo|aquarium/, '🦁'], [/water park|swimming|\bpool\b(?! hall)/, '🏊'], [/pool hall|billiard/, '🎱'], [/bowling/, '🎳'],
  [/arcade|video game/, '🕹️'], [/amusement|theme park|\bfair\b/, '🎡'], [/art museum|art gallery/, '🖼️'],
  [/museum|historic|monument|landmark/, '🏛️'], [/bridge/, '🌉'], [/movie|cinema/, '🎬'],
  [/music|concert|rock club|performing arts|theater|theatre|event space|arts and entertainment/, '🎭'], [/stadium|baseball|race track|arena|sports club/, '🏟️'],
  [/gym|fitness|martial arts|recreation center/, '🏋️'], [/golf/, '⛳'], [/church|chapel|temple|mosque|synagogue/, '⛪'],
  [/cemetery|funeral/, '🪦'],
  // services
  [/dentist/, '🦷'], [/pharmacy/, '💊'], [/veterinar|\bpet\b/, '🐾'],
  [/hospital|emergency|urgent care|medical|doctor|clinic|surgeon|therapy|acupuncture/, '🏥'],
  [/library|bookstore/, '📚'], [/school|university|college|education|student/, '🏫'], [/post office/, '📮'],
  [/shipping|freight|storage|warehouse|recycling/, '📦'], [/bank|atm\b|financial/, '🏦'], [/police/, '🚓'],
  [/courthouse/, '⚖️'], [/hair|salon|barber|cosmetics/, '💇'], [/dry cleaner|laundr/, '👔'], [/tv station/, '📺'],
  [/office|coworking|business|conference|convention|real estate|government|city hall|polling|utility|non-profit|community center/, '🏢'],
  [/hardware|home service/, '🔨'], [/furniture|mattress|appliance|lighting|home store/, '🛋️'],
  [/home \(private\)|apartment|housing|condo/, '🏠'], [/city|neighborhood/, '🏙️'],
  // shops
  [/jewelry/, '💍'], [/shoe/, '👟'], [/clothing|boutique|men's|women's|lingerie|textiles/, '👕'],
  [/electronics|mobile phone|photography/, '📱'], [/bicycle/, '🚲'], [/flower/, '💐'], [/antique/, '🏺'],
  [/toy|hobby|party|crafts|gift/, '🎁'], [/sporting goods|\bgun\b/, '⚾'], [/convenience/, '🏪'],
  [/store|shop|retail|mall|outlet|market|thrift|pawn|boutique/, '🛍️'],
];
const GENERIC_TYPES = /^(restaurant|fast food|food|other|)$/i;

export function placeSymbol(r) {
  const type = str(r.type).trim();
  const kinds = str(r.cuisine).split(',').map((c) => c.trim()).filter(Boolean);
  // "Restaurant" says little: its cuisine says more. Other types say most.
  const texts = GENERIC_TYPES.test(type) ? [...kinds, type] : [type, ...kinds];
  for (const text of texts) {
    const t = text.toLowerCase();
    const hit = SYMBOLS.find(([re]) => re.test(t));
    if (hit) return hit[1];
  }
  return isFoodPlace(r) ? '🍽️' : '📍';
}

// Kinds of places, in broad groups, for the colors of the Timeline's calendar
// (app.js: fillCalendar): from the place's symbol, so they agree with it.
export const PLACE_GROUPS = [
  ['food', 'Food'], ['sweets', 'Coffee & sweets'], ['drinks', 'Drinks'], ['outdoors', 'Outdoors'],
  ['sights', 'Things to do'], ['travel', 'Travel'], ['other', 'Shops & other'],
];
const GROUP_SYMBOLS = {
  sweets: '☕🍵🍩🍦🍬🍫🧁🥐🥯',
  drinks: '🍷🥃🍺🍸',
  outdoors: '🥾🐕🌲🏞️🏖️⛰️🌷🌳🏕️',
  sights: '🦁🏊🎱🎳🕹️🎡🖼️🏛️🌉🎬🎭🏟️🏋️⛳',
  travel: '⛽🧽🅿️🔧🚗🛏️🏨✈️🚆🚌🧭',
  other: '🧺🛒',
};
export function placeGroup(r) {
  const symbol = placeSymbol(r);
  for (const [group, symbols] of Object.entries(GROUP_SYMBOLS)) if (symbols.includes(symbol)) return group;
  return isFoodPlace(r) || symbol === '🍽️' ? 'food' : 'other';
}

// The page about a place on Foursquare (its terms ask for a link wherever
// data from Foursquare is shown).
export const foursquareURL = (id) => (id ? `https://foursquare.com/v/${encodeURIComponent(id)}` : '');

export function newRestaurant(fields = {}) {
  return normalize({ created: stamp(), ...fields });
}

// Properties of the place file this app doesn't use (added in Obsidian or
// another editor: aliases, cssclasses, links…) are kept as they are, in
// `extra`, and written back when the place is saved.
const KNOWN = new Set(['path', 'name', 'rating', 'toTry', 'type', 'cuisine', 'address', 'city', 'state', 'country', 'countryCode',
  'lat', 'lon', 'website', 'phone', 'googlePlaceId', 'foursquareId', 'tags', 'created', 'updated', 'visits', 'dishes', 'photos',
  'notes', 'extra']);
function extraOf(d) {
  const extra = { ...(d.extra && typeof d.extra === 'object' ? d.extra : {}) };
  for (const [key, value] of Object.entries(d)) if (!KNOWN.has(key) && value !== undefined) extra[key] = value;
  for (const key of Object.keys(extra)) if (KNOWN.has(key)) delete extra[key];
  return extra;
}

export function normalize(d) {
  return {
    path: d.path || '',
    name: str(d.name),
    rating: rating(d.rating),
    toTry: d.toTry === true || d.toTry === 'true',
    type: str(d.type),
    cuisine: str(d.cuisine),
    address: str(d.address),
    city: str(d.city),
    state: str(d.state),
    country: str(d.country),
    countryCode: str(d.countryCode),
    lat: num(d.lat),
    lon: num(d.lon),
    website: str(d.website),
    phone: str(d.phone),
    googlePlaceId: str(d.googlePlaceId),
    foursquareId: str(d.foursquareId),
    tags: list(d.tags).map(str).filter(Boolean),
    created: localStamp(d.created),
    updated: localStamp(d.updated),
    visits: list(d.visits).filter((v) => v && typeof v === 'object').map((v) => ({
      date: str(v.date),
      rating: rating(v.rating),
      people: list(v.people).map(str).filter(Boolean),
      notes: str(v.notes),
    })),
    dishes: list(d.dishes).filter((m) => m && typeof m === 'object').map((m) => ({
      name: str(m.name),
      rating: rating(m.rating),
      price: str(m.price),
      notes: str(m.notes),
      image: str(m.image),
    })),
    photos: list(d.photos)
      .map((p) => (typeof p === 'string' ? { file: p } : p))
      .filter((p) => p && typeof p === 'object' && p.file)
      .map((p) => ({ file: str(p.file), title: str(p.title), date: str(p.date) })),
    notes: str(d.notes),
    extra: extraOf(d),
  };
}

export function fromMarkdown(path, text) {
  const { data, body } = parseFrontMatter(text);
  return normalize({ ...data, path, notes: body.trim() });
}

export function toMarkdown(r) {
  const header = {
    name: r.name,
    rating: r.rating || null,
    toTry: r.toTry || null,
    type: r.type,
    cuisine: r.cuisine,
    address: r.address,
    city: r.city,
    state: r.state,
    country: r.country,
    countryCode: r.countryCode,
    lat: r.lat,
    lon: r.lon,
    website: r.website,
    phone: r.phone,
    googlePlaceId: r.googlePlaceId,
    foursquareId: r.foursquareId,
    tags: r.tags,
    created: r.created,
    updated: r.updated,
    visits: sortVisits(r.visits).map((v) => ({
      date: v.date,
      rating: v.rating || null,
      people: v.people,
      notes: v.notes,
    })),
    dishes: r.dishes.map((m) => ({
      name: m.name,
      rating: m.rating || null,
      price: m.price,
      notes: m.notes,
      image: m.image,
    })),
    photos: r.photos.map((p) => ({ file: p.file, title: p.title, date: p.date })),
  };
  const extra = Object.entries(r.extra || {}).filter(([key]) => !(key in header));
  for (const [key, value] of extra) header[key] = value;
  return stringifyFrontMatter(header, r.notes, { keepEmpty: new Set(extra.map(([key]) => key)) });
}

// Newest first.
export function sortVisits(visits) {
  return [...visits].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

export function lastVisit(r) {
  return r.visits.reduce((max, v) => (v.date > max ? v.date : max), '');
}

export function averageVisitRating(r) {
  const rated = r.visits.filter((v) => v.rating);
  return rated.length ? rated.reduce((s, v) => s + v.rating, 0) / rated.length : 0;
}

// The overall rating if set, otherwise the average of rated visits.
export function displayRating(r) {
  return r.rating || Math.round(averageVisitRating(r));
}

export function coverImage(r) {
  return r.photos[0]?.file || r.dishes.find((m) => m.image)?.image || '';
}

// Every image file a restaurant refers to.
export function imagesOf(r) {
  return [...r.photos.map((p) => p.file), ...r.dishes.map((m) => m.image)].filter(Boolean);
}

// The list search, with field filters like tag:brunch (search.js).
export { matches } from './search.js';

// The first line of a place's notes as plain text, for a list card: Markdown
// marks (headings, lists, quotes, emphasis, links) left out. '' without notes.
export function notePreview(notes) {
  const line = str(notes).split('\n').map((l) => l.trim()).find((l) => l && !/^([-*_])\1{2,}$/.test(l));
  if (!line) return '';
  return line
    .replace(/^#{1,6}\s+/, '').replace(/^>\s*/, '').replace(/^([-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '').replace(/(^|\W)[*_](\S|\S.*?\S)[*_](?=\W|$)/g, '$1$2')
    .trim().slice(0, 200);
}

export function placeLine(r) {
  return [r.city, r.state && r.state !== r.city ? r.state : '', r.countryCode && r.countryCode.toUpperCase() !== 'US' ? r.country : '']
    .filter(Boolean)
    .join(', ');
}

// Links that open a navigation app with the restaurant as the destination.
// With a location they use it (exact); otherwise the name and address.
// null when there is nothing to navigate to.
export function directionLinks(r) {
  const hasPoint = Number.isFinite(r.lat) && Number.isFinite(r.lon);
  const where = [r.address, r.city, r.state, r.country].filter(Boolean).join(', ');
  if (!hasPoint && !where) return null;
  const text = encodeURIComponent([r.name, where].filter(Boolean).join(', '));
  const name = encodeURIComponent(r.name || '');
  const ll = hasPoint ? `${r.lat},${r.lon}` : '';
  return {
    apple: hasPoint ? `https://maps.apple.com/?daddr=${ll}&q=${name}` : `https://maps.apple.com/?daddr=${text}`,
    google: `https://www.google.com/maps/dir/?api=1&destination=${hasPoint ? ll : text}`,
    waze: hasPoint ? `https://waze.com/ul?ll=${ll}&navigate=yes` : `https://waze.com/ul?q=${text}&navigate=yes`,
    // Android: lets the user pick any installed map app.
    geo: hasPoint ? `geo:${ll}?q=${ll}(${name})` : `geo:0,0?q=${text}`,
    // For sharing as text: the address, and a link that opens anywhere.
    address: where,
    web: `https://www.google.com/maps/search/?api=1&query=${hasPoint ? ll : text}`,
  };
}

// --- merging two versions of one restaurant (sync conflicts) ---

const filled = (v) => v !== null && v !== undefined && v !== '' && v !== 0;

function mergeText(a, b) {
  if (a === b || !b) return a;
  if (!a) return b;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n\n${b}`;
}

function unionBy(local, remote, key, combine = (l) => l) {
  const out = [...local];
  const index = new Map(local.map((item, i) => [key(item), i]));
  for (const item of remote) {
    const k = key(item);
    if (index.has(k)) out[index.get(k)] = combine(out[index.get(k)], item);
    else { index.set(k, out.length); out.push(item); }
  }
  return out;
}

// Combines this device's version with the server's: nothing that either side
// added is lost. Single values prefer this device's version when it has one.
// (An item deleted on one side but kept on the other comes back.)
export function mergeRestaurants(local, remote) {
  const r = { ...local };
  for (const key of ['name', 'rating', 'type', 'cuisine', 'address', 'city', 'state', 'country', 'countryCode', 'lat', 'lon', 'website', 'phone', 'googlePlaceId', 'foursquareId']) {
    if (!filled(r[key]) && filled(remote[key])) r[key] = remote[key];
  }
  r.created = [local.created, remote.created].filter(Boolean).sort()[0] || '';
  r.tags = [...new Set([...local.tags, ...remote.tags])];
  r.notes = mergeText(local.notes, remote.notes);
  r.visits = unionBy(local.visits, remote.visits, (v) => JSON.stringify([v.date, v.rating, [...v.people].sort(), v.notes]));
  r.dishes = unionBy(local.dishes, remote.dishes, (m) => m.name.trim().toLowerCase(), (l, m) => ({
    ...l,
    rating: l.rating || m.rating,
    price: l.price || m.price,
    notes: mergeText(l.notes, m.notes),
    image: l.image || m.image,
  }));
  r.photos = unionBy(local.photos, remote.photos, (p) => p.file, (l, p) => ({ ...l, title: l.title || p.title, date: l.date || p.date }));
  r.extra = { ...(remote.extra || {}), ...(local.extra || {}) };
  return r;
}

export function mergeMarkdown(path, localText, remoteText) {
  return toMarkdown(mergeRestaurants(fromMarkdown(path, localText), fromMarkdown(path, remoteText)));
}

// Meters between two {lat, lon}.
export function distance(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371e3 * Math.asin(Math.sqrt(h));
}

// Restaurant names compared loosely: case, accents, apostrophes, "&"/"and"
// and a leading "The" don't matter.
// A location typed or pasted in: "35.0737, -85.0931", "35.0737 -85.0931",
// or a map link with the two in it (Google Maps' "@35.07,-85.09" or
// "?q=35.07,-85.09"). → { lat, lon }; null when empty; undefined when it
// isn't a location.
export function parseLatLon(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const pair = s.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) || s.match(/(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)/);
  if (!pair) return undefined;
  const lat = Number(pair[1]);
  const lon = Number(pair[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

export function nameKey(name) {
  return str(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
}

// Whether a place's name fits what was searched for: every word typed (but
// "the", "and"…) starts a word of the name, or the other way round for longer
// words ("calhoun" finds "Calhoun's", "bbq" doesn't find "Waffle House").
const LITTLE_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'at', 'on', 'in']);
export function nameMatches(query, name) {
  const words = nameKey(query).split(' ').filter((w) => w && !LITTLE_WORDS.has(w));
  if (!words.length) return true;
  const have = nameKey(name).split(' ');
  return words.every((w) => have.some((h) => h.startsWith(w) || (h.length >= 4 && w.startsWith(h))));
}

const sameName = (a, b) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
const streetKey = (address) => nameKey(str(address).split(',')[0]);

// The journal restaurant that is this place (from a place search), if any:
// a similar name and within 250 m, or, without coordinates, the same name
// and street address. Chains are told apart by where they are.
export function findInJournal(place, restaurants) {
  const name = nameKey(place.name);
  if (!name) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const r of restaurants) {
    if (!sameName(name, nameKey(r.name))) continue;
    if (r.lat !== null && r.lon !== null && Number.isFinite(place.lat)) {
      const d = distance(place, r);
      if (d <= 250 && d < bestDistance) { best = r; bestDistance = d; }
    } else if (bestDistance === Infinity && r.address && streetKey(r.address) === streetKey(place.street ?? place.address)) {
      best = r;
    }
  }
  return best;
}

// Each place once: OpenStreetMap can have the shop, the fuel station and the
// building as places of their own. Those standing for the same journal entry
// (`mine`) are one; so are those of the same name within 100 m, unless their
// street addresses differ. The first stays, or a later one if only that has a
// street address (but no street or town instead of a venue), with the shortest
// `distance`. `byName`: also keep apart those with another name than the rest
// for the journal entry (a "Walmart Pharmacy" to add next to "Walmart").
const SAME_SPOT = 100; // meters
export function eachPlaceOnce(places, { byName = false } = {}) {
  const kept = [];
  const groups = new Map(); // journal entry (and name), or name: where in `kept`
  const entries = new Map();
  for (const p of places) {
    const name = nameKey(p.name);
    let key = name || p;
    if (p.mine) {
      if (!entries.has(p.mine)) entries.set(p.mine, entries.size);
      key = `#${entries.get(p.mine)} ${byName ? name : ''}`;
    }
    const group = groups.get(key) || [];
    const i = group.find((k) => p.mine || (distance(p, kept[k]) <= SAME_SPOT
      && (!p.street || !kept[k].street || streetKey(p.street) === streetKey(kept[k].street))));
    if (i === undefined) {
      groups.set(key, [...group, kept.length]);
      kept.push(p);
      continue;
    }
    const k = kept[i];
    const better = !k.street && p.street && !(k.venue && !p.venue) ? p : k;
    const nearest = Math.min(p.distance ?? Infinity, k.distance ?? Infinity);
    kept[i] = nearest === Infinity ? better : { ...better, distance: nearest };
  }
  return kept;
}
