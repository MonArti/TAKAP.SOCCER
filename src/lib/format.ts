import i18n from '@/i18n'

const LOCALE_BY_LANG: Record<string, string> = {
  fr: 'fr-FR',
  en: 'en-GB',
  es: 'es-ES',
  ar: 'ar-SA',
}

export function resolveUiLocale(i18nLng: string): string {
  const base = (i18nLng ?? 'fr').split('-')[0] ?? 'fr'
  return LOCALE_BY_LANG[base] ?? 'fr-FR'
}

function appLocale(): string {
  return resolveUiLocale(i18n.language)
}

export function formatDateLocalized(isoDate: string, locale: string) {
  const d = new Date(isoDate + 'T12:00:00')
  return d.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/** Uses current i18n language */
export function formatDateForApp(isoDate: string) {
  return formatDateLocalized(isoDate, appLocale())
}

/** @deprecated prefer formatDateForApp */
export function formatDateFr(isoDate: string) {
  return formatDateLocalized(isoDate, 'fr-FR')
}

/** Date du jour locale `YYYY-MM-DD` (filtres Supabase + comparaisons créneau). */
export function formatTodayLocalYmd(): string {
  const n = new Date()
  const y = n.getFullYear()
  const mo = String(n.getMonth() + 1).padStart(2, '0')
  const d = String(n.getDate()).padStart(2, '0')
  return `${y}-${mo}-${d}`
}

/** PostgREST peut renvoyer string, ou occasionnellement autre chose selon les drivers — on normalise en texte exploitable. */
function scheduleFieldToString(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) ? '' : d.toISOString()
  }
  if (typeof v === 'object' && v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString()
  }
  return String(v)
}

/**
 * Extrait `YYYY-MM-DD` depuis ISO (`2025-04-12T00:00:00`), ou date slash **JJ/MM/AAAA** (usage FR).
 */
function normalizeMatchDateYmd(dateRaw: unknown): string | null {
  const s = scheduleFieldToString(dateRaw).trim()
  const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(s)
  if (isoPrefix) return isoPrefix[1]
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (slash) {
    const day = Number(slash[1])
    const mo = Number(slash[2])
    const y = Number(slash[3])
    if (!Number.isFinite(day) || !Number.isFinite(mo) || !Number.isFinite(y)) return null
    if (mo < 1 || mo > 12 || day < 1 || day > 31) return null
    return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }
  return null
}

/**
 * Normalise une valeur « time » (Postgres, ISO…) avant parsing : fractions de secondes, préfixe date+T…
 */
function normalizeMatchHeureRaw(heureRaw: unknown): string {
  let s = scheduleFieldToString(heureRaw).trim()
  if (!s) return ''
  const afterT = /t(\d{1,2}:\d{2}(?::\d{2})?)/i.exec(s)
  if (afterT) s = afterT[1]
  const hm = /^(\d{1,2}:\d{2}(?::\d{2})?)/.exec(s)
  if (hm) s = hm[1]
  const frac = s.indexOf('.')
  if (frac !== -1) s = s.slice(0, frac)
  return s.trim()
}

/**
 * Décompose une heure de match locale : time PostgreSQL (« HH:mm » / « HH:mm:ss »)
 * ou chaîne démo (« 20h30 »). Retourne null si format non reconnu.
 */
export function parseMatchHeureParts(heureRaw: unknown): { h: number; m: number; s: number } | null {
  const raw = normalizeMatchHeureRaw(heureRaw)
  if (!raw) return { h: 0, m: 0, s: 0 }
  const lower = raw.toLowerCase()
  const fr = /^(\d{1,2})h(\d{2})$/.exec(lower)
  if (fr) {
    const h = Number(fr[1])
    const mi = Number(fr[2])
    if (!Number.isFinite(h) || !Number.isFinite(mi) || h > 23 || mi > 59) return null
    return { h, m: mi, s: 0 }
  }
  const tp = raw.split(':')
  if (tp.length >= 2) {
    const h = parseInt(tp[0] ?? '', 10)
    const mi = parseInt(tp[1] ?? '', 10)
    const secRaw = tp[2]
    const secParsed = secRaw !== undefined && secRaw !== '' ? parseInt(secRaw, 10) : 0
    const s = Number.isNaN(secParsed) ? 0 : secParsed
    if (!Number.isFinite(h) || !Number.isFinite(mi)) return null
    if (h > 23 || mi > 59 || s > 59) return null
    return { h, m: mi, s }
  }
  return null
}

/**
 * True si le créneau du match est déjà passé (fuseau local).
 * - Jours calendaires strictement avant aujourd’hui → masqués même si `heure_match` est dans un format exotique.
 * - Pour « aujourd’hui », compare date + heure ; si l’heure est illisible, on garde le match visible.
 */
export function isMatchSchedulePast(dateMatch: unknown, heureMatch: unknown): boolean {
  const ymd = normalizeMatchDateYmd(dateMatch)
  if (!ymd) return false
  const [ys, mos, ds] = ymd.split('-')
  const y = Number(ys)
  const mo = Number(mos)
  const d = Number(ds)
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return false

  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const matchDayStart = new Date(y, mo - 1, d)

  if (Number.isNaN(matchDayStart.getTime())) return false

  if (matchDayStart.getTime() < todayStart.getTime()) return true
  if (matchDayStart.getTime() > todayStart.getTime()) return false

  const t = parseMatchHeureParts(heureMatch)
  if (!t) return false
  const start = new Date(y, mo - 1, d, t.h, t.m, t.s)
  if (Number.isNaN(start.getTime())) return false
  return start.getTime() < Date.now()
}

/** heure_match from PG time is often "HH:MM:SS" */
export function formatHeure(heure: string) {
  const [h, m] = heure.split(':')
  return `${h}:${m ?? '00'}`
}

/** Affichage heure démo « 20h30 » ou time SQL. */
export function formatHeureAffichage(heure: string) {
  if (heure.includes('h')) return heure
  return formatHeure(heure)
}

export function eurosLocalized(n: number, locale: string) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(n)
}

/** Uses current i18n language */
export function eurosForApp(n: number) {
  return eurosLocalized(n, appLocale())
}

/** @deprecated prefer eurosForApp */
export function euros(n: number) {
  return eurosLocalized(n, 'fr-FR')
}

export type RatingBandKey = 'unrated' | 'beginner' | 'casual' | 'intermediate' | 'strong'

export function ratingBandFromNote(noteMoyenne: number): RatingBandKey {
  if (noteMoyenne <= 0) return 'unrated'
  if (noteMoyenne < 2.25) return 'beginner'
  if (noteMoyenne < 3.25) return 'casual'
  if (noteMoyenne < 4.25) return 'intermediate'
  return 'strong'
}

/** @deprecated prefer ratingBandFromNote + i18n t(`rating_bands.${key}`) */
export function niveauIndicatifFromNote(noteMoyenne: number): string {
  const k = ratingBandFromNote(noteMoyenne)
  const legacy: Record<RatingBandKey, string> = {
    unrated: 'Pas encore noté',
    beginner: 'Débutant',
    casual: 'Loisir',
    intermediate: 'Confirmé',
    strong: 'Très solide',
  }
  return legacy[k]
}

/** Recherche insensible aux accents / casse. */
export function normalizeSearch(s: string) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
}

export function parseNoteMoyenne(v: unknown): number {
  if (typeof v === 'number' && !Number.isNaN(v)) return v
  if (typeof v === 'string') {
    const x = parseFloat(v)
    return Number.isNaN(x) ? 0 : x
  }
  return 0
}

/** True si la date du match (jour calendaire) est passée ou aujourd'hui */
export function isMatchDayPassedOrToday(dateIso: string) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const m = new Date(dateIso + 'T12:00:00')
  m.setHours(0, 0, 0, 0)
  return m.getTime() <= today.getTime()
}
