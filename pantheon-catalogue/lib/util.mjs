// Outils communs : normalisation du texte, années, siècles, catégories.
import { createHash } from 'node:crypto';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const now = () => new Date().toISOString();

/** minuscules, sans accents ni ponctuation superflue */
export function norm(s) {
  return String(s ?? '').toLowerCase().replace(/[’`]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9'\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const STOP = new Set(('le la les l de des du d un une et en au aux a sur dans par pour avec sans ou the of and a an in on at to for with from by '
  + 'der die das und von zu mit den dem il lo gli el los las y del al').split(' '));
export function tokens(s) {
  return [...new Set(norm(s).replace(/['\-]/g, ' ').split(' ').filter(w => w.length >= 2 && !STOP.has(w)))];
}
export function slug(s) { return norm(s).replace(/['\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'inconnu'; }
export function hash(s, n = 12) { return createHash('sha1').update(String(s)).digest('hex').slice(0, n); }
export function strip(s, max = 600) {
  if (s == null) return null;
  const t = String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
}
export const first = v => Array.isArray(v) ? (v.find(x => x != null && String(x).trim() !== '') ?? null) : (v == null || String(v).trim() === '' ? null : v);
export const list = v => v == null ? [] : (Array.isArray(v) ? v : [v]).map(x => String(x).trim()).filter(Boolean);
export const joinL = (v, sep = ', ') => { const l = list(v); return l.length ? l.join(sep) : null; };

/**
 * Années numériques à partir d’un texte de date (« vers 1650 », « 1650-1655 », « 500 av. J.-C. », « 3rd century BCE », « 15e siècle »).
 * Renvoie {y0, y1, certain} ; null si rien d’exploitable. Ne devine jamais : un texte ambigu reste sans année.
 */
export function years(txt, b, e) {
  const nb = Number.isFinite(+b) && b !== null && b !== '' ? +b : null, ne = Number.isFinite(+e) && e !== null && e !== '' ? +e : null;
  if (nb != null || ne != null) return { y0: nb ?? ne, y1: ne ?? nb, certain: !/\b(ca|circa|vers|about|c\.)\b/i.test(String(txt || '')) };
  const t = String(txt ?? '').toLowerCase();
  if (!t.trim()) return null;
  const bc = /(av\.?\s*j\.?-?c|avant j|bce|\bb\.?c\.?\b|v\.\s*chr)/i.test(t);
  const unc = /\b(ca|circa|vers|about|c\.|probably|probablement|attribu|\?)/.test(t);
  const cen = t.match(/(\d{1,2})\s*(?:e|er|ème|eme|th|st|nd|rd)?\s*(?:siècle|siecle|century|jh|jahrhundert|secolo|siglo)/);
  if (cen) { const c = +cen[1]; const y0 = bc ? -(c * 100) : (c - 1) * 100 + 1, y1 = bc ? -((c - 1) * 100 + 1) : c * 100; return { y0, y1, certain: false }; }
  const ys = [...t.matchAll(/(?<![\d.])(\d{1,4})(?![\d.])/g)].map(m => +m[1]).filter(y => y > 0 && y < 2100);
  if (!ys.length) return null;
  let y0 = ys[0], y1 = ys.length > 1 ? ys[1] : ys[0];
  if (ys.length > 1 && y1 < y0 && String(y1).length < String(y0).length) y1 = +String(y0).slice(0, String(y0).length - String(y1).length) + String(y1); // 1650-55
  if (bc) { y0 = -y0; y1 = -y1; if (y0 > y1) [y0, y1] = [y1, y0]; }
  if (!bc && y0 < 100 && !/\b(ad|apr|j\.?-?c)/.test(t)) return null; // « 12 » seul : trop ambigu
  return { y0: Math.min(y0, y1), y1: Math.max(y0, y1), certain: !unc };
}
/** code de siècle : 15 = XVe siècle, -5 = Ve siècle av. J.-C., 0 = inconnu */
export function century(y) { if (y == null || !Number.isFinite(y)) return 0; return y > 0 ? Math.floor((y - 1) / 100) + 1 : -(Math.floor((-y - 1) / 100) + 1); }
export function centuryLabel(c) {
  if (!c) return 'Période inconnue';
  const r = n => { const R = [['M', 1000], ['CM', 900], ['D', 500], ['CD', 400], ['C', 100], ['XC', 90], ['L', 50], ['XL', 40], ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1]]; let o = ''; for (const [s, v] of R) while (n >= v) { o += s; n -= v } return o; };
  return c > 0 ? `${r(c)}${c == 1 ? 'er' : 'e'} siècle` : `${r(-c)}${c == -1 ? 'er' : 'e'} siècle av. J.-C.`;
}
export function era(y) {
  if (y == null) return 'inconnue';
  if (y < -3000) return 'Préhistoire'; if (y < 500) return 'Antiquité'; if (y < 1500) return 'Moyen Âge';
  if (y < 1800) return 'Époque moderne'; if (y < 1945) return 'XIXe – début XXe siècle'; return 'Époque contemporaine';
}

/** catégories normalisées (classement du musée universel) */
export const CATS = {
  peinture: 'Peinture', dessin: 'Dessin et aquarelle', estampe: 'Estampe et gravure', photographie: 'Photographie', sculpture: 'Sculpture',
  manuscrit: 'Manuscrit et enluminure', livre: 'Livre et document', carte: 'Carte et globe', affiche: 'Affiche', textile: 'Textile, tapisserie et costume',
  orfevrerie: 'Orfèvrerie, bijou et métal', ceramique: 'Céramique et verre', mobilier: 'Mobilier et objet décoratif', monnaie: 'Monnaie, médaille et sceau',
  arme: 'Arme et armure', instrument: 'Instrument scientifique ou de musique', archeologie: 'Objet archéologique', rituel: 'Objet rituel et ethnographique',
  architecture: 'Architecture et monument', nature: 'Spécimen naturel et fossile', mosaique: 'Mosaïque et vitrail', autre: 'Autre objet patrimonial'
};
const CATRX = [
  ['mosaique', /mosai|stained glass|vitrail|vitraux|glasmalerei/],
  ['manuscrit', /manuscri|illuminat|enlumin|codex|book of hours|livre d'heures|miniature \(illumin/],
  ['carte', /\bmap\b|\bmaps\b|carte geograph|\bcarte\b|atlas|globe|cartograph|portolan/],
  ['affiche', /poster|affiche|plakat/],
  ['photographie', /photograph|daguerreo|albumen|gelatin silver|ambrotype|tintype|cyanotype|negative|photo\b|fotograf|stereoscop|stereograph|lantern slide|contact sheet/],
  ['estampe', /\bprint\b|prints|etching|engraving|woodcut|lithograph|mezzotint|aquatint|estampe|gravure|eau-forte|xylograph|screenprint|serigraph|ukiyo|woodblock|drypoint/],
  ['dessin', /drawing|dessin|sketch|esquisse|watercolou?r|aquarelle|gouache|pastel|chalk|charcoal|sanguine|zeichnung/],
  ['peinture', /painting|peinture|oil on|huile sur|tempera|fresco|fresque|panel|retable|altarpiece|triptych|icon\b|icone|canvas|toile|gemalde|dipinto/],
  ['sculpture', /sculpt|statue|statuette|bust|buste|relief|figurine|bronze figure|marble|marbre|terracotta figure|carving|skulptur/],
  ['textile', /textile|tapestr|tapisser|costume|dress|robe|kimono|embroider|broderie|lace|dentelle|carpet|tapis|rug\b|garment|fabric|tissu|quilt|silk/],
  ['orfevrerie', /jewel|bijou|ring\b|necklace|collier|brooch|broche|gold|silver|orfevr|goldsmith|chalice|calice|crown|couronne|reliquar|enamel|email\b/],
  ['ceramique', /ceramic|ceramique|porcelain|porcelaine|faience|earthenware|stoneware|pottery|poterie|vase|amphora|amphore|bowl|jar\b|glass|verre|terracotta|terre cuite/],
  ['mobilier', /furniture|mobilier|cabinet|chair|chaise|table\b|commode|clock|horloge|pendule|automat|decorative|decoratif|lacquer|laque|ivory|ivoire|snuff|tabatiere/],
  ['monnaie', /coin|monnaie|medal|medaille|seal\b|sceau|token|jeton|numism/],
  ['arme', /armou?r|armure|helmet|casque|sword|epee|dagger|poignard|weapon|arme\b|gun|fusil|pistol|shield|bouclier|arrow/],
  ['instrument', /instrument|astrolab|telescope|microscope|sextant|violin|violon|lute|luth|harp|harpe|flute|guitar|piano|drum|tambour|organ\b/],
  ['rituel', /mask|masque|ritual|rituel|fetish|fetiche|ceremonial|ceremoni|amulet|amulette|totem|ethnograph|reliquary|reliquaire/],
  ['archeologie', /archaeolog|archeolog|excavat|fouille|sarcophag|stele|tablet|tablette|cuneiform|papyrus|ostracon|fibula|fibule|shard|tesson|antiquit|funerary|funeraire/],
  ['architecture', /architect|building|batiment|monument|temple|church|eglise|cathedral|castle|chateau|bridge|pont\b|facade|ruins|ruines/],
  ['nature', /fossil|fossile|specimen|mineral|meteorite|skeleton|squelette|herbarium|herbier|shell\b|coquillage|taxiderm/],
  ['livre', /\bbook\b|\bbooks\b|livre|document|letter\b|lettre|charter|charte|manuscript letter|archive|newspaper|journal|incunab|\bmenus?\b|ephemera|pamphlet|broadside|correspondence|\bvolume\b|text\b/],
];
export function category(...labels) {
  const t = norm(labels.filter(Boolean).join(' | '));
  if (!t) return 'autre';
  for (const [k, rx] of CATRX) if (rx.test(t)) return k;
  return 'autre';
}
/** grandes aires culturelles (filtre « civilisation ») — seulement si la source les nomme */
const CIVRX = [
  ['Égypte ancienne', /egypt|egypte|pharaon|ptolema/], ['Grèce antique', /\bgreek|grec|grece|hellenist|attic|attique|corinth|minoan|minoen|mycen|cycladic/],
  ['Rome antique', /\broman\b|romain|rome antique|etrusc|etrusq/], ['Mésopotamie et Proche-Orient ancien', /mesopotam|assyr|babylon|sumer|akkad|hittite|phoenic|phenic|achaemenid|achemen|sassanian|sassanide|parthian|elam/],
  ['Monde islamique', /islam|ottoman|persian|perse|iran|safavid|mamluk|mamelouk|mughal|moghol|abbasid|umayyad|fatimid|seljuk|nasrid|qajar/],
  ['Chine', /china|chinese|chinois|chine|ming|qing|tang dynasty|song dynasty|han dynasty|yuan dynasty|zhou|shang/], ['Japon', /japan|japon|japanese|edo period|meiji|heian|kamakura|muromachi|momoyama/],
  ['Corée', /korea|coree|joseon|goryeo|silla/], ['Inde et Asie du Sud', /india|inde|indien|mughal|gupta|chola|nepal|sri lanka|pakistan|bengal/],
  ['Asie du Sud-Est', /thai|cambod|khmer|vietnam|indonesia|java|burm|birman|laos|philippin|malay/], ['Asie centrale et Tibet', /tibet|mongol|central asia|asie centrale|bactria|gandhara/],
  ['Afrique subsaharienne', /\bafrica|afrique|benin|yoruba|dogon|kongo|ashanti|akan|baule|baoule|fang|igbo|bamana|senufo|ethiopia|ethiopie|nok|ife\b|mali\b|ghana|nigeria|cameroon|cameroun|zulu|luba|chokwe/],
  ['Amériques précolombiennes', /pre-?columbian|precolomb|maya|aztec|azteque|inca|olmec|moche|nazca|zapotec|mixtec|teotihuacan|toltec|chimu|taino/],
  ['Peuples autochtones d’Amérique du Nord', /native american|amerindien|first nations|inuit|navajo|hopi|lakota|haida|tlingit|cherokee|pueblo|sioux|iroquois/],
  ['Océanie', /oceani|polynes|melanes|micrones|maori|aborigin|papua|papou|hawaii|fiji|samoa|tonga|vanuatu|solomon|new guinea|marquesas/],
  ['Byzance', /byzant/], ['Europe médiévale', /medieval|medievale|gothic|gothique|romanesque|roman\s*\(art|carolingian|carolingien|merovingian|viking|anglo-saxon|celtic|celte/],
];
export function civilisation(...labels) {
  const t = norm(labels.filter(Boolean).join(' | '));
  if (!t) return null;
  for (const [k, rx] of CIVRX) if (rx.test(t)) return k;
  return null;
}
export const clean = o => { for (const k in o) if (o[k] == null || (Array.isArray(o[k]) && !o[k].length) || (typeof o[k] === 'object' && !Array.isArray(o[k]) && !Object.keys(o[k]).length)) delete o[k]; return o; };
