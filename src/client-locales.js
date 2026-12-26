/**
 * Translation dictionaries for the browser half. All eight locale ids shipped
 * by @deepseek-ai/dsh-client-locale receive a complete, flat key set.
 */
import { zh } from './locales/zh.js'
import { en } from './locales/en.js'
import { ja } from './locales/ja.js'
import { es } from './locales/es.js'
import { fr } from './locales/fr.js'
import { de } from './locales/de.js'
import { ru } from './locales/ru.js'
import { pt } from './locales/pt.js'

export { zh, en, ja, es, fr, de, ru, pt }

/** Supported ids, in the Language row's display order. */
export const LOCALE_IDS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']

/** Dictionaries keyed by their locale id, as LocaleRuntime.register expects. */
export const LOCALES = { zh, en, ja, es, fr, de, ru, pt }
