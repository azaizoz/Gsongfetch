/** Which preset suits a genre tag; unit-tested. */

/** [words looked for, preset key]: the first hit wins, so narrow genres
 * come before the broad ones that contain them. */
const RULES: [string, string][] = [
  // metal and heavy
  ["progressive deathcore|symphonic deathcore", "knight"],
  ["deathcore|slam", "worldend"],
  ["trap metal|rage rap", "dogboy"],
  ["black metal", "frostnatt"],
  ["death metal|grindcore|grind", "slab"],
  ["doom|stoner|sludge", "slowburn"],
  ["viking|folk metal|pagan|power metal|symphonic metal", "mead"],
  ["progressive metal|djent", "knight"],
  ["nu metal|rap metal|rap rock", "basement"],
  ["metalcore|post hardcore", "home"],
  ["industrial", "ind"],
  ["gothic|goth|darkwave|dark wave", "goth"],
  ["thrash|speed metal|heavy metal|metal", "biker"],
  // rock
  ["post punk|coldwave|cold wave", "metr"],
  ["dream pop|shoegaze", "fouram"],
  ["grunge", "spin"],
  ["psychedelic|psychedelia", "mars"],
  ["progressive rock|prog rock|post rock|art rock", "prog"],
  ["hard rock|classic rock", "hunt"],
  ["new wave|80s rock|glam", "latefee"],
  ["visual kei|j rock", "kei"],
  ["anime|anisong", "otaku"],
  ["stadium|britpop", "pes"],
  ["southern rock|blues|country|folk|soundtrack|films", "devil"],
  // rap
  ["trip hop|downtempo", "bus"],
  ["phonk", "drift"],
  ["memphis", "taperot"],
  ["tunisian", "houma"],
  ["emo rap", "rebel"],
  ["rage", "motorcade"],
  ["melodic trap", "valet"],
  ["boom bap|old school hip hop|old school rap", "kitchen"],
  ["g funk|west coast", "culdesac"],
  ["southern hip hop|southern rap|crunk", "glades"],
  ["cloud rap|alternative rap|alternative hip hop", "bus"],
  ["underground", "trash"],
  ["trap|drill", "dogboy"],
  ["rap|hip hop", "nba"],
  // electronic and pop
  ["witch house", "skaz"],
  ["hardstyle|hardcore techno|gabber", "gym"],
  ["techno|house|trance", "halle"],
  ["hyperpop", "virus"],
  ["synthwave|synth pop|synthpop|retrowave", "vice"],
  ["city pop", "mayonaka"],
  ["electro|electronic|electronica|edm|drum and bass|dubstep", "cyber"],
  // soul, reggae, jazz, voices, world
  ["neo soul", "soul"],
  ["2000s r&b", "habibi"],
  ["r&b|rnb", "velvet"],
  ["soul|funk", "soul"],
  ["reggae|dub|ska|dancehall", "rasta"],
  ["jazz|swing", "bluesmoke"],
  ["crooner|oldies|easy listening", "waste"],
  ["italian", "gabe"],
  ["classical|opera|orchestral", "lift"],
  ["rai", "wahrane"],
  ["tarab|arabic", "sbeh"],
  ["salsa|son cubano|latin|mariachi", "mariachi"],
  // broad names, last
  ["punk|indie|alternative|garage", "deadman"],
  ["rock", "hunt"],
  ["pop|dance|disco", "mog"],
];

const PATTERNS = RULES.map(([words, key]) =>
  ({ key, pattern: new RegExp(`(?<![a-z0-9])(?:${words})(?![a-z0-9])`) }));

/** Preset key for a genre such as "Rap/Hip Hop"; null when none fits. */
export function presetForGenre(genre: string): string | null {
  const text = genre
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[-_/]+/g, " ")
    .replace(/\s+/g, " ");
  return PATTERNS.find(({ pattern }) => pattern.test(text))?.key ?? null;
}
