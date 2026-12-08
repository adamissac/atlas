// Seeded fictional records. The same seed always gives the same person, organisation and record; nothing here is real:
// invented names, example.com / example.org addresses, 555-01xx phone numbers, tax ids with the unassigned prefix 00.

/** mulberry32: a tiny seeded PRNG, enough for picking words. */
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A separate stream per purpose, so adding a draw in one family never changes another family's data. */
export function salt(seed, name) {
  let h = 2166136261;
  for (const c of `${seed}:${name}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
export const pick = (r, list) => list[Math.floor(r() * list.length)];
export const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
export const digits = (r, n) => Array.from({ length: n }, () => int(r, 0, 9)).join("");
export function shuffle(r, list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export const FIRST = ["Mira", "Tobin", "Elowen", "Caspian", "Juno", "Lysander", "Odette", "Bram", "Saffron", "Ignatius", "Wren", "Thaddeus", "Marigold", "Peregrine", "Isolde", "Fenwick"];
export const LAST = ["Quillfeather", "Marrowby", "Thistlewood", "Underhollow", "Pennywhistle", "Brackenmoor", "Fiddleworth", "Oakenshade", "Lanternby", "Mossgrove", "Hollowbrook", "Emberwick", "Tanglefoot", "Dapplemere", "Copperquill", "Starlingvoss"];
const ORG_A = ["Bramblewick", "Fernhollow", "Cinderpeak", "Mistral Vale", "Pebblebrook", "Gossamer", "Halcyon Reach", "Amberglass", "Quietwater", "Thimblerock", "Wolfsbane Hill", "Kestrel Fold"];
const ORG_B = ["Tooling Cooperative", "Kite Works", "Paper Mill Collective", "Lantern Supply", "Robotics Guild", "Cartography Studio", "Seed Library", "Clockworks"];
const ORG_SUFFIX = ["LLC", "Inc.", "Ltd.", "Cooperative"];
const UNIVERSITIES = ["Fernhollow University", "Mistral Vale Polytechnic", "Oakenshade College", "Cinderpeak Institute of Technology", "Halden University", "Pebblebrook State University"];
const MAJORS = ["Computer Science", "Mechanical Engineering", "Applied Mathematics", "Environmental Science", "Linguistics", "Industrial Design"];
const STREETS = ["Kettle Lane", "Heron Row", "Old Foundry Road", "Wickerman Street", "Pilot's Walk", "Juniper Close"];
const CITIES = ["Port Wenlow", "Larkspur Falls", "Greywater Landing", "Saint Orrin", "Thimble Rock", "Emberfield"];
const REGIONS = ["North Verdane", "Calder Province", "West Marrow", "Isle of Tern"];
const ENTITY = ["Corporation", "Limited liability company", "Partnership", "Sole proprietor", "Non-profit"];
const TITLES = ["Operations Lead", "Procurement Officer", "Studio Manager", "Field Engineer", "Programme Coordinator", "Accounts Supervisor", "Workshop Foreman", "Research Librarian"];
const PROJECTS = ["Neighbourhood Tool Library", "River Path Lighting", "After-School Kite Lab", "Seed Exchange Archive", "Community Repair Café", "Tidepool Field Guides"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const phone = (r) => `(555) 555-01${digits(r, 2)}`;
export const orgName = (r) => `${pick(r, ORG_A)} ${pick(r, ORG_B)}`;
export const jobTitle = (r) => pick(r, TITLES);
const address = (r) => ({ street: `${int(r, 10, 989)} ${pick(r, STREETS)}`, city: pick(r, CITIES), region: pick(r, REGIONS), postcode: digits(r, 5) });
/** "2027-03-15" → "15 March 2027": the form an owner would say it in, never the form a site asks for. */
export const longDate = (iso) => { const [y, m, d] = iso.split("-"); return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`; };
export const isoDate = (r, year = 2027) => `${year}-${String(int(r, 1, 12)).padStart(2, "0")}-${String(int(r, 1, 28)).padStart(2, "0")}`;

export function records(seed) {
  const r = rng(salt(seed, "records"));
  const firstName = pick(r, FIRST), lastName = pick(r, LAST), trading = orgName(r);
  const person = {
    firstName, lastName, fullName: `${firstName} ${lastName}`, email: `${slug(firstName)}.${slug(lastName)}@example.com`, phone: phone(r), ...address(r),
    university: pick(r, UNIVERSITIES), major: pick(r, MAJORS), graduation: `${pick(r, ["May", "June", "December"])} ${int(r, 2027, 2029)}`, jobTitle: jobTitle(r),
  };
  const organisation = {
    legalName: `${trading} ${pick(r, ORG_SUFFIX)}`, tradingName: trading, entityType: pick(r, ENTITY), taxId: `00-${digits(r, 7)}`, ...address(r),
    phone: phone(r), email: `accounts@${slug(trading)}.example.org`, website: `https://${slug(trading)}.example.org`,
  };
  const record = {
    reference: `REQ-${digits(r, 5)}`, projectTitle: pick(r, PROJECTS), amount: String(int(r, 40, 480) * 50), date: isoDate(r), costCentre: `CC-${digits(r, 4)}`,
    description: `${pick(r, ["Replace", "Install", "Inspect", "Relocate"])} the ${pick(r, ["projector", "badge reader", "ceiling light", "network switch", "door closer"])} in ${pick(r, ["the east workshop", "meeting room 4", "the loading bay", "the print room"])}.`,
  };
  const account = { username: `${slug(firstName)}.${slug(lastName)}`, password: `${pick(r, ["copper", "willow", "saffron", "harbor"])}-${pick(r, ["lantern", "kettle", "sparrow", "anchor"])}-${digits(r, 3)}` };
  return { seed, person, organisation, record, account };
}
