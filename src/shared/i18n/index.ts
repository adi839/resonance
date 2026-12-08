import { en, type Messages } from './en'

type Leaf = string | { readonly [k: string]: string }

/** Dot-paths to every message, e.g. "library.songs". */
type Paths<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${P}${K}`
    : T[K] extends { other: string }
      ? `${P}${K}`
      : Paths<T[K], `${P}${K}.`>
}[keyof T & string]

export type MessageKey = Paths<typeof en>
export type Vars = Record<string, string | number>

const catalogs: Record<string, Messages> = { en }
let locale = 'en'
let plural = new Intl.PluralRules(locale)

export function setLocale(next: string): void {
  if (!catalogs[next]) return
  locale = next
  plural = new Intl.PluralRules(next)
}

export function getLocale(): string {
  return locale
}

function lookup(key: string): Leaf | undefined {
  let node: unknown = catalogs[locale] ?? en
  for (const part of key.split('.')) {
    if (node && typeof node === 'object') node = (node as Record<string, unknown>)[part]
    else return undefined
  }
  return node as Leaf | undefined
}

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const v = vars[name]
    if (v === undefined) return `{${name}}`
    return typeof v === 'number' ? v.toLocaleString(locale) : v
  })
}

/** Translate a key. Plural messages use `vars.count`. Missing keys return the key itself. */
export function t(key: MessageKey, vars?: Vars): string {
  const leaf = lookup(key)
  if (leaf === undefined) return key
  if (typeof leaf === 'string') return interpolate(leaf, vars)
  const count = Number(vars?.count ?? 0)
  const cat = plural.select(count)
  return interpolate(leaf[cat] ?? leaf.other ?? key, vars)
}
